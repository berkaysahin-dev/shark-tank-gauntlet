import { NextRequest, NextResponse } from "next/server";
import { sanitizeUserInput } from "@/lib/security";
import { buildEvaluationPrompt, buildObjectionPrompt, buildVerdictPrompt } from "@/lib/prompts";
import { checkAndConsumeFreeAiQuota, extractClientIp, peekFreeAiQuota } from "@/lib/rateLimit";
import { JURORS } from "@/config/personas";
import {
  simulateInitialObjection,
  simulateEvaluation,
  simulateVerdict,
} from "@/lib/simulation";
import { JurorConfig, PitchData, TurnExchange } from "@/types/gauntlet";
import { Language } from "@/locales/i18n";

const GEMINI_MODELS = ["gemini-3.8-flash", "gemini-flash-latest", "gemini-flash-lite-latest"];
const OPENAI_MODEL = "gpt-4o-mini";
const LLM_TIMEOUT_MS = 20000;
const MAX_BODY_BYTES = 32 * 1024; // 32 KB strict request cap
const MAX_HISTORY_ITEMS = 10;

interface GenerateOptions {
  json?: boolean;
  maxTokens: number;
  temperature: number;
}

interface ProviderCallResult {
  text: string | null;
  errorType?: "invalid_key" | "rate_limited" | "provider_error";
}

function isAllowedRequestOrigin(req: NextRequest): boolean {
  const secFetchSite = req.headers.get("sec-fetch-site");
  if (secFetchSite === "cross-site") {
    return false;
  }

  const origin = req.headers.get("origin");
  if (!origin) {
    return true;
  }

  try {
    const originHost = new URL(origin).host.toLowerCase();
    const requestHost = (req.headers.get("x-forwarded-host") || req.headers.get("host") || "").toLowerCase();
    if (!requestHost) return true;
    return originHost === requestHost;
  } catch {
    return false;
  }
}

function resolveCanonicalJuror(input: unknown): JurorConfig | null {
  if (!input || typeof input !== "object") return null;
  const candidateId = (input as { id?: unknown }).id;
  if (typeof candidateId !== "string") return null;
  return JURORS.find((j) => j.id === candidateId) ?? null;
}

function sanitizePitch(input: unknown): PitchData | null {
  if (!input || typeof input !== "object") return null;
  const raw = input as Record<string, unknown>;
  const productName = sanitizeUserInput(typeof raw.productName === "string" ? raw.productName : "", 120);
  const oneLiner = sanitizeUserInput(typeof raw.oneLiner === "string" ? raw.oneLiner : "", 400);
  if (!productName || !oneLiner) return null;

  return {
    productName,
    oneLiner,
    targetAudience: sanitizeUserInput(typeof raw.targetAudience === "string" ? raw.targetAudience : "", 150),
    pricingModel: sanitizeUserInput(typeof raw.pricingModel === "string" ? raw.pricingModel : "", 150),
  };
}

function sanitizeHistory(input: unknown): TurnExchange[] {
  if (!Array.isArray(input)) return [];
  const validIds = new Set(JURORS.map((j) => j.id));
  const result: TurnExchange[] = [];

  for (const item of input.slice(0, MAX_HISTORY_ITEMS)) {
    if (!item || typeof item !== "object") continue;
    const raw = item as Record<string, unknown>;
    if (typeof raw.jurorId !== "string" || !validIds.has(raw.jurorId as JurorConfig["id"])) continue;

    const delta = Number(raw.scoreDelta);
    const conviction = Number(raw.resultingConviction);

    result.push({
      jurorId: raw.jurorId as JurorConfig["id"],
      objection: sanitizeUserInput(typeof raw.objection === "string" ? raw.objection : "", 400),
      userResponse: sanitizeUserInput(typeof raw.userResponse === "string" ? raw.userResponse : "", 600),
      jurorReaction: sanitizeUserInput(typeof raw.jurorReaction === "string" ? raw.jurorReaction : "", 400),
      scoreDelta: Number.isFinite(delta) ? Math.max(-35, Math.min(40, Math.round(delta))) : 0,
      resultingConviction: Number.isFinite(conviction) ? Math.max(0, Math.min(100, Math.round(conviction))) : 50,
      isFatal: Boolean(raw.isFatal),
      timestamp: typeof raw.timestamp === "number" && Number.isFinite(raw.timestamp) ? raw.timestamp : Date.now(),
    });
  }

  return result;
}

function sanitizeJurorStates(input: unknown): Record<string, { conviction: number }> {
  const safe: Record<string, { conviction: number }> = {};
  if (!input || typeof input !== "object") return safe;
  const raw = input as Record<string, unknown>;

  for (const juror of JURORS) {
    const entry = raw[juror.id];
    if (entry && typeof entry === "object") {
      const conv = Number((entry as { conviction?: unknown }).conviction);
      safe[juror.id] = {
        conviction: Number.isFinite(conv) ? Math.max(0, Math.min(100, Math.round(conv))) : juror.initialConviction,
      };
    }
  }
  return safe;
}

async function callServerGemini(key: string, prompt: string, opts: GenerateOptions): Promise<ProviderCallResult> {
  let lastError: "invalid_key" | "rate_limited" | "provider_error" = "provider_error";

  for (const model of GEMINI_MODELS) {
    try {
      const response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-goog-api-key": key },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: {
              maxOutputTokens: opts.maxTokens,
              temperature: opts.temperature,
              thinkingConfig: { thinkingBudget: 0 },
              ...(opts.json ? { responseMimeType: "application/json" } : {}),
            },
          }),
          signal: AbortSignal.timeout(LLM_TIMEOUT_MS),
        }
      );
      if (!response.ok) {
        if (response.status === 401 || response.status === 403) return { text: null, errorType: "invalid_key" };
        if (response.status === 429) {
          lastError = "rate_limited";
          continue;
        }
        lastError = "provider_error";
        continue;
      }
      const data = await response.json();
      const text = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || null;
      if (text) return { text };
      lastError = "provider_error";
    } catch {
      lastError = "provider_error";
    }
  }

  return { text: null, errorType: lastError };
}

async function callServerOpenAI(key: string, prompt: string, opts: GenerateOptions): Promise<ProviderCallResult> {
  try {
    const response = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model: OPENAI_MODEL,
        messages: [{ role: "user", content: prompt }],
        max_tokens: opts.maxTokens,
        temperature: opts.temperature,
        ...(opts.json ? { response_format: { type: "json_object" } } : {}),
      }),
      signal: AbortSignal.timeout(LLM_TIMEOUT_MS),
    });
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) return { text: null, errorType: "invalid_key" };
      if (response.status === 429) return { text: null, errorType: "rate_limited" };
      return { text: null, errorType: "provider_error" };
    }
    const data = await response.json();
    const text = data.choices?.[0]?.message?.content?.trim() || null;
    return { text };
  } catch {
    return { text: null, errorType: "provider_error" };
  }
}

async function generateWithServerKeys(
  prompt: string,
  opts: GenerateOptions
): Promise<ProviderCallResult> {
  const geminiKey = process.env.GEMINI_API_KEY?.trim();
  const openaiKey = process.env.OPENAI_API_KEY?.trim();

  if (geminiKey) {
    const res = await callServerGemini(geminiKey, prompt, opts);
    if (res.text) return res;
    if (!openaiKey) return res;
  }
  if (openaiKey) {
    return await callServerOpenAI(openaiKey, prompt, opts);
  }
  return { text: null };
}

export async function GET(req: NextRequest) {
  const serverAiAvailable = Boolean(
    process.env.GEMINI_API_KEY?.trim() || process.env.OPENAI_API_KEY?.trim()
  );
  if (!serverAiAvailable) {
    return NextResponse.json({
      serverAiAvailable: false,
      remaining: 0,
      limit: 0,
    });
  }
  const ip = extractClientIp(req.headers);
  const quota = await peekFreeAiQuota(ip);
  return NextResponse.json({
    serverAiAvailable: quota.globalRemaining > 0,
    remaining: quota.remaining,
    limit: quota.limit,
  });
}

export async function POST(req: NextRequest) {
  try {
    if (!isAllowedRequestOrigin(req)) {
      return NextResponse.json({ error: "Forbidden origin" }, { status: 403 });
    }

    const contentLength = Number(req.headers.get("content-length") || 0);
    if (contentLength > MAX_BODY_BYTES) {
      return NextResponse.json({ error: "Payload too large" }, { status: 413 });
    }

    const rawText = await req.text();
    if (Buffer.byteLength(rawText, "utf8") > MAX_BODY_BYTES) {
      return NextResponse.json({ error: "Payload too large" }, { status: 413 });
    }

    const body = JSON.parse(rawText) as Record<string, unknown>;
    const action = typeof body.action === "string" ? body.action : "";
    const targetLang: Language = body.lang === "tr" ? "tr" : "en";
    const rawConviction = Number(body.currentConviction);
    const currentConviction = Number.isFinite(rawConviction)
      ? Math.max(0, Math.min(100, rawConviction))
      : 50;

    if (
      action !== "generate_objection" &&
      action !== "evaluate_response" &&
      action !== "generate_verdict"
    ) {
      return NextResponse.json({ error: "Invalid action" }, { status: 400 });
    }

    const safePitch = sanitizePitch(body.pitch);
    if (!safePitch) {
      return NextResponse.json({ error: "Missing or invalid pitch data" }, { status: 400 });
    }

    const hasServerKeys = Boolean(
      process.env.GEMINI_API_KEY?.trim() || process.env.OPENAI_API_KEY?.trim()
    );

    let canUseServerAi = false;
    let fallbackReason: "no_key" | "rate_limited" | "provider_error" | undefined = hasServerKeys
      ? undefined
      : "no_key";
    let quotaRemaining = 0;
    let quotaLimit = 0;

    if (hasServerKeys) {
      const ip = extractClientIp(req.headers);
      const quota = await checkAndConsumeFreeAiQuota(ip);
      quotaRemaining = quota.remaining;
      quotaLimit = quota.limit;
      if (quota.allowed) {
        canUseServerAi = true;
      } else {
        fallbackReason = "rate_limited";
      }
    }

    // 1. Action: Generate initial objection
    if (action === "generate_objection") {
      const canonicalJuror = resolveCanonicalJuror(body.juror ?? { id: body.jurorId });
      if (!canonicalJuror) {
        return NextResponse.json({ error: "Invalid juror" }, { status: 400 });
      }

      if (canUseServerAi) {
        const prompt = buildObjectionPrompt(canonicalJuror, safePitch, targetLang);
        const result = await generateWithServerKeys(prompt, { maxTokens: 250, temperature: 0.8 });
        if (result.text) {
          return NextResponse.json({
            objection: sanitizeUserInput(result.text, 500),
            mode: "server-ai",
            quotaRemaining,
            quotaLimit,
          });
        }
        fallbackReason = result.errorType === "rate_limited" ? "rate_limited" : "provider_error";
      }

      const objectionText = simulateInitialObjection(canonicalJuror, safePitch, targetLang);
      return NextResponse.json({
        objection: objectionText,
        mode: "offline",
        fallbackReason,
        quotaRemaining,
        quotaLimit,
      });
    }

    // 2. Action: Evaluate user counter-response
    if (action === "evaluate_response") {
      const canonicalJuror = resolveCanonicalJuror(body.juror ?? { id: body.jurorId });
      const cleanUserResponse = sanitizeUserInput(
        typeof body.userResponse === "string" ? body.userResponse : "",
        1000
      );
      if (!canonicalJuror || !cleanUserResponse) {
        return NextResponse.json({ error: "Missing evaluation inputs" }, { status: 400 });
      }

      const cleanObjection = sanitizeUserInput(
        typeof body.objection === "string" ? body.objection : "",
        600
      );

      if (canUseServerAi) {
        const prompt = buildEvaluationPrompt(
          canonicalJuror,
          cleanObjection,
          cleanUserResponse,
          currentConviction,
          targetLang
        );
        const result = await generateWithServerKeys(prompt, {
          json: true,
          maxTokens: 300,
          temperature: 0.7,
        });
        if (result.text) {
          try {
            const parsed = JSON.parse(result.text);
            const rawDelta = typeof parsed.scoreDelta === "number" ? parsed.scoreDelta : 0;
            const delta = Math.max(-35, Math.min(40, Math.round(rawDelta)));
            const resultingConviction = Math.max(0, Math.min(100, currentConviction + delta));
            return NextResponse.json({
              jurorReaction: sanitizeUserInput(String(parsed.jurorReaction ?? ""), 500),
              scoreDelta: delta,
              resultingConviction,
              isFatal: Boolean(parsed.isFatal),
              mode: "server-ai",
              quotaRemaining,
              quotaLimit,
            });
          } catch {
            fallbackReason = "provider_error";
          }
        } else {
          fallbackReason = result.errorType === "rate_limited" ? "rate_limited" : "provider_error";
        }
      }

      const simResult = simulateEvaluation(
        canonicalJuror,
        safePitch,
        cleanObjection,
        cleanUserResponse,
        currentConviction,
        targetLang
      );
      return NextResponse.json({
        ...simResult,
        mode: "offline",
        fallbackReason,
        quotaRemaining,
        quotaLimit,
      });
    }

    // 3. Action: Generate final verdict dossier
    const boundedHistory = sanitizeHistory(body.history);
    const safeStates = sanitizeJurorStates(body.jurorStates);
    const baseSummary = simulateVerdict(safePitch, boundedHistory, safeStates, targetLang);

    if (canUseServerAi && boundedHistory.length > 0) {
      const prompt = buildVerdictPrompt(safePitch, boundedHistory, safeStates, targetLang);
      const result = await generateWithServerKeys(prompt, {
        json: true,
        maxTokens: 400,
        temperature: 0.65,
      });
      if (result.text) {
        try {
          const parsed = JSON.parse(result.text);
          return NextResponse.json({
            ...baseSummary,
            valuationVerdict: sanitizeUserInput(
              String(parsed.valuationVerdict || baseSummary.valuationVerdict),
              140
            ),
            lethalVulnerability: sanitizeUserInput(
              String(parsed.lethalVulnerability || baseSummary.lethalVulnerability),
              320
            ),
            strategicRemedy: sanitizeUserInput(
              String(parsed.strategicRemedy || baseSummary.strategicRemedy),
              320
            ),
            mode: "server-ai",
            quotaRemaining,
            quotaLimit,
          });
        } catch {
          fallbackReason = "provider_error";
        }
      }
    }

    return NextResponse.json({
      ...baseSummary,
      mode: "offline",
      fallbackReason,
      quotaRemaining,
      quotaLimit,
    });
  } catch {
    return NextResponse.json({ error: "Internal processing error" }, { status: 500 });
  }
}

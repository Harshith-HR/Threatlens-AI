import { generateText } from "ai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { ScanSession } from "./scan-types";

interface ProviderTarget {
  label: string;
  model: string;
  baseURL: string;
  apiKey: string;
}

const GEMINI_FALLBACKS = ["gemini-2.5-flash-lite"];
const OPENROUTER_FALLBACKS = ["openrouter/free", "google/gemini-3.8-flash"];

function buildTargets(): ProviderTarget[] {
  const targets: ProviderTarget[] = [];
  const geminiKey = process.env.GEMINI_API_KEY?.trim();
  const openRouterKey = process.env.OPENROUTER_API_KEY?.trim();

  if (geminiKey) {
    const primary = process.env.GEMINI_MODEL?.trim() || "gemini-2.5-flash";
    const models = [
      primary,
      ...GEMINI_FALLBACKS.filter((m) => m !== primary),
    ];
    for (const model of models) {
      targets.push({
        label: "google-ai-studio",
        model,
        baseURL: "https://generativelanguage.googleapis.com/v1beta/openai/",
        apiKey: geminiKey,
      });
    }
  }

  if (openRouterKey) {
    const primary =
      process.env.OPENROUTER_MODEL?.trim() || "google/gemma-4-31b-it:free";
    const models = [
      primary,
      ...OPENROUTER_FALLBACKS.filter((m) => m !== primary),
    ];
    for (const model of models) {
      targets.push({
        label: "openrouter",
        model,
        baseURL: "https://openrouter.ai/api/v1",
        apiKey: openRouterKey,
      });
    }
  }

  return targets;
}

export async function analyzeWithAI(
  scan: ScanSession,
  signal: AbortSignal,
): Promise<NonNullable<ScanSession["ai"]>> {
  const targets = buildTargets();
  if (targets.length === 0) {
    return {
      status: "skipped",
      text: "Add GEMINI_API_KEY or OPENROUTER_API_KEY to .env to enable AI analysis. Evidence and remediation are available without AI.",
    };
  }

  const instructions =
    "You are ThreatLens's Chief AI Security Analyst. Your analysis must be accessible to both business leaders (non-technical) and engineers (technical). Format your output in clean, structured Markdown with the following 4 distinct sections:\n\n" +
    "### 1. Executive Summary (For Non-Technical Leaders)\n" +
    "Explain in 2-3 clear, jargon-free sentences what was found, what overall threat level this represents (Critical, High, Moderate, or Low), and in simple terms what an attacker could realistically do (e.g. eavesdrop on sensitive user credentials, tamper with web traffic, or abuse exposed services). Do NOT use raw hexadecimal IDs or cryptic jargon in this section.\n\n" +
    "### 2. Business Impact & Real-World Consequences\n" +
    "Provide 3 concise bullet points explaining what these findings mean for the organization's business (e.g. Credential & Data Confidentiality risks, Regulatory/Compliance exposure such as GDPR/PCI-DSS, Service Availability).\n\n" +
    "### 3. Key Observations & Findings Breakdown\n" +
    "Group the observed findings by severity (High, Medium, Low). For each finding, provide its clear human-readable title, observed fact, and why it matters.\n\n" +
    "### 4. Prioritized Engineering Remediation Roadmap\n" +
    "Provide step-by-step actionable remediation with practical configuration examples (e.g. Nginx, Apache, or firewall rules) that IT/DevOps engineers can copy and deploy.\n\n" +
    "Treat supplied findings as facts; never invent CVEs or exploit claims. Output clean, readable Markdown.";

  const prompt = JSON.stringify({
    target: new URL(scan.target).origin,
    coverage: scan.coverage.slice(0, 2),
    findings: scan.findings.slice(0, 40).map((f) => ({
      id: f.id,
      title: f.title,
      severity: f.severity,
      evidence: f.evidence,
      confidence: f.confidence,
      remediation: f.remediation,
    })),
    pages: scan.pages.length,
  });

  const errors: string[] = [];

  for (const target of targets) {
    if (signal.aborted) {
      return {
        status: "failed",
        model: target.model,
        text: "AI analysis interrupted; scan evidence is retained.",
      };
    }

    try {
      const provider = createOpenAICompatible({
        name: target.label,
        baseURL: target.baseURL,
        apiKey: target.apiKey,
      });

      const result = await generateText({
        model: provider.chatModel(target.model),
        maxOutputTokens: 2000,
        maxRetries: 0,
        abortSignal: AbortSignal.any([signal, AbortSignal.timeout(45000)]),
        instructions,
        prompt,
      });

      if (!result.text.trim()) {
        throw new Error("Empty AI response received.");
      }
      return { status: "complete", model: target.model, text: result.text };
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      console.error(`AI Analysis error (${target.label}/${target.model}):`, errorMsg);
      errors.push(`${target.label}/${target.model}: ${errorMsg}`);
    }
  }

  return {
    status: "failed",
    model: targets[0].model,
    text: signal.aborted
      ? "AI analysis interrupted; scan evidence is retained."
      : `AI analysis failed across all configured providers (${errors.join(" | ")}). Scan evidence is retained.`,
  };
}

/**
 * A tiny, hand-maintained model registry: per-token pricing keyed by model id,
 * plus the resolver that maps a provider-reported model string to a table entry.
 *
 * This is the data layer for the cost helpers in `cost.ts` (kept separate so the
 * volatile table and the stable cost math evolve independently — mirrors the
 * `errors.ts` / `transport.ts` split).
 *
 * **Pricing is best-effort and goes stale.** A wrong price is worse than an
 * absent one (a confident wrong number can land in a billing dashboard), so the
 * table is kept small — the most commonly used models across the three providers,
 * not an exhaustive catalog — resolution refuses to guess (see {@link findModel}),
 * and every lookup accepts an `options.models` override to correct or extend it
 * without waiting for a release. See {@link PRICING_VERIFIED_ON} for when these
 * numbers were last checked.
 *
 * Prices verified 2026-12-18 against:
 * - Anthropic: https://platform.claude.com/docs/en/about-claude/pricing
 * - OpenAI:    https://developers.openai.com/api/docs/pricing
 * - Google:    https://aistudio.google.com/docs/pricing (ai.google.dev redirects here)
 *
 * Prompt-cache rates: Anthropic's (read 0.1× input — 0.05× on Opus 5.5/Sonnet 5.5,
 * 0.025× on Fable 5.1/5.2; write 1.25× input = the 5-minute TTL rate, so 1-hour writes under-bill) and Gemini's
 * (read 0.1× input, tiered for the Pro models) are carried. OpenAI's are carried
 * per-row as published — the discount is not a fixed multiple there (0.05×–0.1× on the
 * gpt-5.x/6.x rows, 0.25×–0.5× on the older gpt-4.x/o-series ones) — and left unset
 * on the `-pro` models, whose
 * cached rate the page doesn't list; the cost helpers then fall back to the full
 * input rate (never a fabricated discount), keeping the "a wrong price is worse
 * than undefined" stance.
 */

/** USD price per 1,000,000 tokens — the unit every provider publishes. */
export type ModelPricing = {
  /** Price per 1M input (prompt) tokens, in USD. */
  inputPerMTok: number;
  /** Price per 1M output (completion) tokens, in USD. */
  outputPerMTok: number;
  /**
   * Price per 1M prompt-cache **read** tokens, in USD (a discounted re-use of a
   * cached prefix; ~0.1× input for Anthropic and Gemini). Omit when unknown — the
   * cost helpers then bill cache reads at the normal `inputPerMTok` (no fake
   * discount). Can be tiered via `highTier.cachedInputPerMTok` (Gemini 2.5 Pro).
   */
  cachedInputPerMTok?: number;
  /**
   * Price per 1M prompt-cache **write** tokens, in USD (Anthropic charges a premium
   * to populate the cache: 1.25× input for the 5-minute TTL, 2× for 1-hour). This
   * field models the common 5-minute rate; 1-hour writes are under-billed. Omit when
   * the provider has no separate write charge (OpenAI/Gemini) or it's unknown — the
   * cost helpers then bill writes at `inputPerMTok`.
   */
  cacheWriteInputPerMTok?: number;
  /**
   * A higher pricing tier some models charge for large-context requests (e.g.
   * Gemini 2.5 Pro doubles its rate above 200k prompt tokens). When set, the cost
   * helpers switch **both** input and output to these rates once a request's prompt
   * exceeds `aboveInputTokens`. Omit for the (common) flat-priced models.
   */
  highTier?: {
    /** Prompt-token count above which `highTier` rates apply (exclusive). */
    aboveInputTokens: number;
    inputPerMTok: number;
    outputPerMTok: number;
    /**
     * The cache-**read** rate at this tier, when it too is tiered (Gemini 2.5 Pro
     * doubles its cached-input rate above 200k, mirroring its input rate). Omit to
     * keep using the base `cachedInputPerMTok` above the threshold.
     */
    cachedInputPerMTok?: number;
  };
};

/** A resolved model registry entry: its canonical id and pricing. */
export type ModelInfo = {
  /** The canonical table key this entry resolved to (not the queried string). */
  id: string;
  pricing: ModelPricing;
};

/**
 * Options accepted by {@link findModel} and the cost helpers. `models` is an
 * extra/override pricing table merged **over** the built-in one (a colliding key
 * wins), so callers can price their own models or correct a stale built-in entry
 * without a library release.
 */
export type CostOptions = {
  models?: Record<string, ModelPricing>;
};

/**
 * The date the {@link MODELS} prices were last verified, as an ISO `YYYY-MM-DD`
 * string. Exposed so callers can reason about staleness programmatically.
 */
export const PRICING_VERIFIED_ON = "2026-12-18";

/**
 * The built-in pricing table — the most commonly used models across the three
 * providers (current + recent generations, and the cheap tiers). Anything else
 * resolves via the `options.models` override. Not exported directly: its shape is
 * an implementation detail, so access goes through {@link findModel} /
 * {@link listModels}.
 *
 * Gemini 2.5 Pro is tiered ($1.25/$10.00 ≤200k prompt tokens, $2.50/$15.00 above),
 * Claude Haiku 5.5 is tiered (5× above 100k prompt tokens), and so are the recent
 * OpenAI models (2× input, 1.5× output above 272K prompt tokens) — carried via {@link ModelPricing.highTier} so the cost helpers pick the
 * right tier from the request's prompt size.
 */
const MODELS: Record<string, ModelPricing> = {
  // Anthropic. Cache read = 0.1× input, cache write = 1.25× input (5-minute TTL).
  // Exceptions: cache read is 0.05× input on Opus 5.5 ($0.20) and Sonnet 5.5
  // ($0.10), and 0.025× on Fable 5.1 ($0.25) and Fable 5.2 ($0.20).
  // Fable 5.2 needs its exact key: without it, `claude-fable-5-2` resolves to
  // `claude-fable-5` via the digit-snapshot rule and bills the old $10/$1 rates.
  "claude-fable-5-2": {
    inputPerMTok: 8,
    outputPerMTok: 40,
    cachedInputPerMTok: 0.2,
    cacheWriteInputPerMTok: 10,
  },
  "claude-fable-5-1": {
    inputPerMTok: 10,
    outputPerMTok: 50,
    cachedInputPerMTok: 0.25,
    cacheWriteInputPerMTok: 12.5,
  },
  "claude-fable-5": {
    inputPerMTok: 10,
    outputPerMTok: 50,
    cachedInputPerMTok: 1,
    cacheWriteInputPerMTok: 12.5,
  },
  // Opus 5.5 (2026-09-22) is the default. Its exact key is load-bearing: without
  // it, `claude-opus-5-5` resolves to `claude-opus-5` via the digit-snapshot rule.
  "claude-opus-5-5": {
    inputPerMTok: 4,
    outputPerMTok: 20,
    cachedInputPerMTok: 0.2,
    cacheWriteInputPerMTok: 5,
  },
  // Opus 5 is "legacy" since Opus 5.5 (not retired before 2027-07-24).
  "claude-opus-5": {
    inputPerMTok: 5,
    outputPerMTok: 25,
    cachedInputPerMTok: 0.5,
    cacheWriteInputPerMTok: 6.25,
  },
  "claude-opus-4-8": {
    inputPerMTok: 5,
    outputPerMTok: 25,
    cachedInputPerMTok: 0.5,
    cacheWriteInputPerMTok: 6.25,
  },
  "claude-opus-4-7": {
    inputPerMTok: 5,
    outputPerMTok: 25,
    cachedInputPerMTok: 0.5,
    cacheWriteInputPerMTok: 6.25,
  },
  "claude-opus-4-6": {
    inputPerMTok: 5,
    outputPerMTok: 25,
    cachedInputPerMTok: 0.5,
    cacheWriteInputPerMTok: 6.25,
  },
  // Sonnet 5.5 needs its exact key for the same reason as Opus 5.5.
  "claude-sonnet-5-5": {
    inputPerMTok: 2,
    outputPerMTok: 10,
    cachedInputPerMTok: 0.1,
    cacheWriteInputPerMTok: 2.5,
  },
  // Sonnet 5 is the balanced tier of the Claude 5 family. The launch intro price
  // ($2/$10) was made the standard price — the planned 2026-09-01 increase to $3/$15
  // was cancelled.
  "claude-sonnet-5": {
    inputPerMTok: 2,
    outputPerMTok: 10,
    cachedInputPerMTok: 0.2,
    cacheWriteInputPerMTok: 2.5,
  },
  "claude-sonnet-4-6": {
    inputPerMTok: 3,
    outputPerMTok: 15,
    cachedInputPerMTok: 0.3,
    cacheWriteInputPerMTok: 3.75,
  },
  // Haiku 5.5 bills 5× above 100k prompt tokens (cache reads/writes count toward
  // the threshold). Its cache-write rate rises too ($0.625), but `highTier` has no
  // write field, so writes above 100k under-bill at the base $0.125.
  "claude-haiku-5-5": {
    inputPerMTok: 0.1,
    outputPerMTok: 0.5,
    cachedInputPerMTok: 0.01,
    cacheWriteInputPerMTok: 0.125,
    highTier: {
      aboveInputTokens: 100_000,
      inputPerMTok: 0.5,
      outputPerMTok: 2.5,
      cachedInputPerMTok: 0.05,
    },
  },
  "claude-haiku-4-5": {
    inputPerMTok: 1,
    outputPerMTok: 5,
    cachedInputPerMTok: 0.1,
    cacheWriteInputPerMTok: 1.25,
  },
  // OpenAI. Cache read is published per model (not a fixed multiple — 0.05×–0.1× on
  // the 5.x/6.x rows, 0.25×–0.5× on the gpt-4.x/o-series ones); no separate
  // cache-write charge (caching is automatic). The `-pro` rows omit
  // cachedInputPerMTok — the page lists no cached rate for them (see header note).
  // Long context: prompts above 272K input tokens bill 2× input and 1.5× output
  // (`highTier`), and 2× the cache rate (per the pricing page's long-context columns).
  // gpt-6-astra (2026-09-03) is the flagship above the 5.6 line.
  "gpt-6-astra": {
    inputPerMTok: 10,
    outputPerMTok: 50,
    cachedInputPerMTok: 1,
    highTier: {
      aboveInputTokens: 272_000,
      inputPerMTok: 20,
      outputPerMTok: 75,
      cachedInputPerMTok: 2,
    },
  },
  // gpt-6.3-astra (same price as gpt-6.2-astra) is the newest flagship.
  "gpt-6.3-astra": {
    inputPerMTok: 8,
    outputPerMTok: 40,
    cachedInputPerMTok: 0.4,
    highTier: {
      aboveInputTokens: 272_000,
      inputPerMTok: 16,
      outputPerMTok: 60,
      cachedInputPerMTok: 0.8,
    },
  },
  // gpt-6.2-astra/-sol: gpt-6.2-sol is the default: same price as
  // gpt-6.1-sol. Its page rejects `reasoning_effort: "none"` and states no
  // Chat Completions tool-calling rule (unverified).
  "gpt-6.2-astra": {
    inputPerMTok: 8,
    outputPerMTok: 40,
    cachedInputPerMTok: 0.4,
    highTier: {
      aboveInputTokens: 272_000,
      inputPerMTok: 16,
      outputPerMTok: 60,
      cachedInputPerMTok: 0.8,
    },
  },
  "gpt-6.2-sol": {
    inputPerMTok: 2,
    outputPerMTok: 10,
    cachedInputPerMTok: 0.1,
    highTier: {
      aboveInputTokens: 272_000,
      inputPerMTok: 4,
      outputPerMTok: 15,
      cachedInputPerMTok: 0.2,
    },
  },
  // gpt-6.1-sol: same price as gpt-6-sol, half the cache rate. The 6.1 pages say
  // "Tool calling requires the Responses API" (not Chat Completions).
  // gpt-6.1-terra (2026-10-26) replaces gpt-5.6-terra as the mid tier.
  "gpt-6.1-sol": {
    inputPerMTok: 2,
    outputPerMTok: 10,
    cachedInputPerMTok: 0.1,
    highTier: {
      aboveInputTokens: 272_000,
      inputPerMTok: 4,
      outputPerMTok: 15,
      cachedInputPerMTok: 0.2,
    },
  },
  "gpt-6.1-terra": {
    inputPerMTok: 1,
    outputPerMTok: 5,
    cachedInputPerMTok: 0.05,
    highTier: {
      aboveInputTokens: 272_000,
      inputPerMTok: 2,
      outputPerMTok: 7.5,
      cachedInputPerMTok: 0.1,
    },
  },
  // gpt-6-sol/-luna (GA 2026-09-22). Their pages say Chat Completions "supports
  // function calling only with `reasoning_effort` set to `none`".
  "gpt-6-sol": {
    inputPerMTok: 2,
    outputPerMTok: 10,
    cachedInputPerMTok: 0.2,
    highTier: {
      aboveInputTokens: 272_000,
      inputPerMTok: 4,
      outputPerMTok: 15,
      cachedInputPerMTok: 0.4,
    },
  },
  "gpt-6-luna": {
    inputPerMTok: 0.1,
    outputPerMTok: 0.5,
    cachedInputPerMTok: 0.01,
    highTier: {
      aboveInputTokens: 272_000,
      inputPerMTok: 0.2,
      outputPerMTok: 0.75,
      cachedInputPerMTok: 0.02,
    },
  },
  // The 5.6 family (GA 2026-07-09) is tiered Sol/Terra/Luna — no mini/nano this
  // generation. Prices are the post-2026-08-22 cut. Sol's promo ($4/$20) ended
  // 2026-11-30; the page now lists the standard $5/$30.
  "gpt-5.6-sol": {
    inputPerMTok: 5,
    outputPerMTok: 30,
    cachedInputPerMTok: 0.5,
    highTier: {
      aboveInputTokens: 272_000,
      inputPerMTok: 10,
      outputPerMTok: 45,
      cachedInputPerMTok: 1,
    },
  },
  "gpt-5.6-terra": {
    inputPerMTok: 2,
    outputPerMTok: 12,
    cachedInputPerMTok: 0.2,
    highTier: {
      aboveInputTokens: 272_000,
      inputPerMTok: 4,
      outputPerMTok: 18,
      cachedInputPerMTok: 0.4,
    },
  },
  "gpt-5.6-luna": {
    inputPerMTok: 0.2,
    outputPerMTok: 1.2,
    cachedInputPerMTok: 0.02,
    highTier: {
      aboveInputTokens: 272_000,
      inputPerMTok: 0.4,
      outputPerMTok: 1.8,
      cachedInputPerMTok: 0.04,
    },
  },
  "gpt-5.5": {
    inputPerMTok: 5,
    outputPerMTok: 30,
    cachedInputPerMTok: 0.5,
    highTier: {
      aboveInputTokens: 272_000,
      inputPerMTok: 10,
      outputPerMTok: 45,
      cachedInputPerMTok: 1,
    },
  },
  // gpt-5.5-pro has no published cache-read rate → omit it (falls back to full input).
  "gpt-5.5-pro": {
    inputPerMTok: 30,
    outputPerMTok: 180,
    highTier: {
      aboveInputTokens: 272_000,
      inputPerMTok: 60,
      outputPerMTok: 270,
    },
  },
  "gpt-5.4": {
    inputPerMTok: 2.5,
    outputPerMTok: 15,
    cachedInputPerMTok: 0.25,
    highTier: {
      aboveInputTokens: 272_000,
      inputPerMTok: 5,
      outputPerMTok: 22.5,
      cachedInputPerMTok: 0.5,
    },
  },
  "gpt-5.4-mini": {
    inputPerMTok: 0.75,
    outputPerMTok: 4.5,
    cachedInputPerMTok: 0.075,
  },
  // gpt-5.4-nano shuts down 2027-04-01 (→ gpt-6-luna); kept for cost calc.
  "gpt-5.4-nano": {
    inputPerMTok: 0.2,
    outputPerMTok: 1.25,
    cachedInputPerMTok: 0.02,
  },
  // gpt-4o, gpt-4o-mini, gpt-4.1 and gpt-4.1-mini shut down 2027-01-14 (→
  // gpt-6-luna); kept for cost calc.
  "gpt-4o": { inputPerMTok: 2.5, outputPerMTok: 10, cachedInputPerMTok: 1.25 },
  "gpt-4o-mini": {
    inputPerMTok: 0.15,
    outputPerMTok: 0.6,
    cachedInputPerMTok: 0.075,
  },
  "gpt-4.1": { inputPerMTok: 2, outputPerMTok: 8, cachedInputPerMTok: 0.5 },
  "gpt-4.1-mini": {
    inputPerMTok: 0.4,
    outputPerMTok: 1.6,
    cachedInputPerMTok: 0.1,
  },
  // o3 shut down 2026-12-11 (→ gpt-6.2-sol); kept for cost calc of usage logs.
  o3: { inputPerMTok: 2, outputPerMTok: 8, cachedInputPerMTok: 0.5 },
  // Google (Gemini). Cache read = 0.1× input (tiered for the Pro models). The
  // published rates are the text/image/video ones; audio input bills higher on the
  // flash models and isn't modelled here.
  // gemini-4-argon (GA 2026-10-13) is the flagship. Google publishes an intro rate
  // ($2/$10, cache $0.10) through 2026-11-30 and this standard rate from 2026-12-01
  // — carried for the same reason as the Flash promo below. gemini-4-carbon
  // (2026-11-10) has the identical standard rate. gemini-4-argon shut down
  // 2026-12-15 and now auto-routes to carbon (same price); kept for cost calc.
  // From 2027-01-12 Google bills Gemini 4 cache writes at 1.25× input and
  // defaults to a 5-minute TTL with a 0.05× read rate (opt-out available) — not
  // modelled; re-check these cached rates then.
  "gemini-4-carbon": {
    inputPerMTok: 4,
    outputPerMTok: 20,
    cachedInputPerMTok: 0.2,
  },
  "gemini-4-neon": {
    inputPerMTok: 3,
    outputPerMTok: 15,
    cachedInputPerMTok: 0.15,
  },
  "gemini-4-argon": {
    inputPerMTok: 4,
    outputPerMTok: 20,
    cachedInputPerMTok: 0.2,
  },
  // gemini-4-hydrogen (Stable, 2026-11) is the default: flat $1.50/$7.50, no promo,
  // implicit caching only.
  "gemini-4-hydrogen": {
    inputPerMTok: 1.5,
    outputPerMTok: 7.5,
    cachedInputPerMTok: 0.075,
  },
  "gemini-helium": {
    inputPerMTok: 1.5,
    outputPerMTok: 7.5,
    cachedInputPerMTok: 0.075,
  },
  // 3.6/3.7/3.8 Flash share one price. Google publishes a promo rate ($0.75/$3.75,
  // cache $0.075) through 2026-12-31 and this standard rate from 2027-01-01. The
  // standard rate is carried (same stance as Sonnet 5 had: over-bill during the promo
  // rather than silently under-bill after it ends).
  "gemini-3.8-flash": {
    inputPerMTok: 1.5,
    outputPerMTok: 7.5,
    cachedInputPerMTok: 0.15,
  },
  // 3.7 Flash now auto-routes to 3.8, and 3.5 Flash to 3.6 (both gone from the
  // pricing page); kept for cost calc of older usage.
  "gemini-3.7-flash": {
    inputPerMTok: 1.5,
    outputPerMTok: 7.5,
    cachedInputPerMTok: 0.15,
  },
  "gemini-3.6-flash": {
    inputPerMTok: 1.5,
    outputPerMTok: 7.5,
    cachedInputPerMTok: 0.15,
  },
  "gemini-3.5-flash": {
    inputPerMTok: 1.5,
    outputPerMTok: 9,
    cachedInputPerMTok: 0.15,
  },
  "gemini-3.5-flash-lite": {
    inputPerMTok: 0.3,
    outputPerMTok: 2.5,
    cachedInputPerMTok: 0.03,
  },
  // gemini-3.1-flash-lite shuts down 2027-05-07 (→ gemini-3.5-flash-lite).
  "gemini-3.1-flash-lite": {
    inputPerMTok: 0.25,
    outputPerMTok: 1.5,
    cachedInputPerMTok: 0.025,
  },
  // The 2.5 generation is superseded by 3.x/4.x. gemini-2.5-pro and -flash shut
  // down 2026-12-01 (requests now auto-route to gemini-3.8-flash and
  // gemini-3.5-flash-lite, billed at their rates); gemini-2.5-flash-lite is "not
  // deprecated". Kept for cost calc of usage logs.
  "gemini-2.5-pro": {
    inputPerMTok: 1.25,
    outputPerMTok: 10,
    cachedInputPerMTok: 0.125,
    highTier: {
      aboveInputTokens: 200_000,
      inputPerMTok: 2.5,
      outputPerMTok: 15,
      cachedInputPerMTok: 0.25,
    },
  },
  "gemini-2.5-flash": {
    inputPerMTok: 0.3,
    outputPerMTok: 2.5,
    cachedInputPerMTok: 0.03,
  },
  "gemini-2.5-flash-lite": {
    inputPerMTok: 0.1,
    outputPerMTok: 0.4,
    cachedInputPerMTok: 0.01,
  },
  // Embeddings (input-only; `outputPerMTok: 0`). Each full id is its own exact
  // key — the digit-suffix resolver (see findModel) would not resolve a word
  // suffix like `-small`/`-large` from a `text-embedding-3` base.
  "text-embedding-3-small": { inputPerMTok: 0.02, outputPerMTok: 0 },
  "text-embedding-3-large": { inputPerMTok: 0.13, outputPerMTok: 0 },
  // gemini-embedding-001 shuts down 2028-05-14 (→ gemini-embedding-2). It is no
  // longer on the pricing page; $0.15 is the rate it last listed (2026-09-05).
  "gemini-embedding-001": { inputPerMTok: 0.15, outputPerMTok: 0 },
  // gemini-embedding-2 (the Google embed default) is multimodal and priced per
  // modality; this is the text rate (image/audio/video embeddings bill higher and
  // aren't modelled).
  "gemini-embedding-2": { inputPerMTok: 0.2, outputPerMTok: 0 },
};

/**
 * Resolve a provider-reported model string to its {@link ModelInfo}, or
 * `undefined` if unknown (the normal case for custom/unconfigured models).
 *
 * Resolution, against the built-in table merged with `options.models` (overrides
 * win on a key collision):
 * 1. **Exact** key match.
 * 2. **Dated-snapshot prefix**: a key `k` matches when the reported id is `k`
 *    followed by `"-"` and a **digit** — i.e. a date/version snapshot such as
 *    `gpt-4.1-2025-04-14` → `gpt-4.1` or `claude-opus-4-8-20250101` → `claude-opus-4-8`.
 *    The longest such key wins (so `gpt-4.1-mini-2025-04-14` → `gpt-4.1-mini`,
 *    not `gpt-4.1`).
 *
 * The digit requirement is deliberate: a **sibling** model whose suffix is a word
 * (`gpt-4.1-nano`, `gemini-2.5-flash-lite`) is priced differently by the provider,
 * so it must **not** inherit a base key's price. Such ids return `undefined` (price
 * them via `options.models`) rather than a confident wrong number — matching this
 * module's "absent beats wrong" stance. (Namespaced gateway ids like
 * `openai/gpt-4.1` don't start with a key and miss for the same reason.)
 *
 * The returned `pricing` is a fresh copy, so mutating it can't corrupt the registry.
 */
export function findModel(
  model: string,
  options?: CostOptions,
): ModelInfo | undefined {
  // Common path: no overrides → search MODELS directly (no merge allocation).
  const overrides = options?.models;
  return resolve(model, overrides ? { ...MODELS, ...overrides } : MODELS);
}

/** Exact-then-dated-snapshot resolution over a single (already-merged) table. */
function resolve(
  model: string,
  table: Record<string, ModelPricing>,
): ModelInfo | undefined {
  const exact = table[model];
  if (exact !== undefined) {
    return { id: model, pricing: clonePricing(exact) };
  }
  // Carry the matched pricing alongside the key (per CLAUDE.md: don't re-index by
  // key after the loop) and keep the longest matching key.
  let best: ModelInfo | undefined;
  for (const [key, pricing] of Object.entries(table)) {
    if (!model.startsWith(`${key}-`)) {
      continue;
    }
    // Only a date/version snapshot (next char is a digit) is the same model; a
    // word suffix (`-nano`, `-lite`, `-mini`) is a differently-priced sibling.
    const snapshotChar = model.charAt(key.length + 1);
    if (snapshotChar < "0" || snapshotChar > "9") {
      continue;
    }
    if (best === undefined || key.length > best.id.length) {
      best = { id: key, pricing };
    }
  }
  return best === undefined
    ? undefined
    : { id: best.id, pricing: clonePricing(best.pricing) };
}

/**
 * The built-in models, as a fresh array of `{ id, pricing }` (a copy — mutating
 * it does not affect the registry). Does not include `options.models` overrides,
 * which are per-call.
 */
export function listModels(): ModelInfo[] {
  return Object.entries(MODELS).map(([id, pricing]) => ({
    id,
    pricing: clonePricing(pricing),
  }));
}

/** A deep-enough copy of a pricing entry so callers can't mutate the registry. */
function clonePricing(pricing: ModelPricing): ModelPricing {
  return pricing.highTier === undefined
    ? { ...pricing }
    : { ...pricing, highTier: { ...pricing.highTier } };
}

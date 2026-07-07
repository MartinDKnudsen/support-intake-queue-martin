// LLM-driven intake gate: a clean interface so a real LLM implementation can
// later replace StubLLM without touching callers. StubLLM is deterministic
// (keyword-based) - fine for a take-home, and easy to test against a fake
// gate that lies about its output (see isGrounded).

export type ChatMessage = { role: 'user' | 'bot'; text: string }

export type Category = 'printer' | 'login' | 'network' | 'general'
export type Scope = 'me' | 'team' | 'all'

export type ExtractedFields = { category: Category; description: string; affectedScope: Scope }

export type LLMExtractResult =
  | { status: 'ready'; fields: ExtractedFields }
  | { status: 'need_more'; question: string }

export interface LLMGate {
  extract(messages: ChatMessage[]): Promise<LLMExtractResult>
}

// Shared by StubLLM's extraction and isGrounded's evidence check, so the two
// never disagree about what counts as "printer-ish" or "everyone-ish" text.
export const CATEGORY_RULES: Record<'printer' | 'login' | 'network', RegExp> = {
  printer: /printer|toner|paper jam/i,
  login: /log[ -]?in|password|account (locked|access)|credential/i,
  network: /network|wifi|wi-fi|internet|vpn|can'?t connect|connection/i,
}

export const SCOPE_RULES: Record<Scope, RegExp> = {
  all: /\ball\b|everyone|everybody|entire (company|office|building)|whole (company|office)/i,
  team: /\bteam\b|my team|department|colleagues/i,
  me: /\bmyself\b|\b(?:only|just)\b[\s\S]*?\bme\b/i,
}

function rawUserTextOf(messages: ChatMessage[]): string {
  return messages
    .filter((m) => m.role === 'user')
    .map((m) => m.text)
    .join(' ')
    .trim()
}

function detectCategory(text: string): Category {
  for (const category of ['printer', 'login', 'network'] as const) {
    if (CATEGORY_RULES[category].test(text)) return category
  }
  return 'general'
}

function detectScope(text: string): Scope | undefined {
  for (const scope of ['all', 'team', 'me'] as const) {
    if (SCOPE_RULES[scope].test(text)) return scope
  }
  return undefined
}

export const StubLLM: LLMGate = {
  async extract(messages) {
    const text = rawUserTextOf(messages)
    if (text.length === 0) {
      return { status: 'need_more', question: "What's going on? Please describe the problem you're experiencing." }
    }
    const scope = detectScope(text)
    if (!scope) {
      return {
        status: 'need_more',
        question: 'Does this issue affect just you, your whole team, or everyone in the company?',
      }
    }
    return { status: 'ready', fields: { category: detectCategory(text), description: text, affectedScope: scope } }
  },
}

// Anti-hallucination guard: recomputes evidence from the raw conversation
// text independently of whatever the LLMGate claims, so it catches a gate
// that fabricates fields it was never given.
export function isGrounded(fields: ExtractedFields, rawUserText: string): boolean {
  const text = rawUserText.toLowerCase()

  const validCategory: Category[] = ['printer', 'login', 'network', 'general']
  if (!validCategory.includes(fields.category)) return false
  if (fields.category !== 'general' && !CATEGORY_RULES[fields.category].test(rawUserText)) return false

  const validScope: Scope[] = ['me', 'team', 'all']
  if (!validScope.includes(fields.affectedScope)) return false
  if (!SCOPE_RULES[fields.affectedScope].test(rawUserText)) return false

  const description = fields.description.trim()
  if (description.length === 0) return false
  if (!text.includes(description.toLowerCase())) return false

  return true
}

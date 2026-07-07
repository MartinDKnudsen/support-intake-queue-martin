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

// A message can be non-empty and still be too thin to act on (e.g. "network
// all"). Require a handful of words before treating text as a real
// description, so we don't create a ticket off something trivial.
const MIN_DESCRIPTION_WORDS = 4

function wordCount(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length
}

function hasMinimumContent(text: string): boolean {
  return wordCount(text) >= MIN_DESCRIPTION_WORDS
}

function rawUserTextOf(messages: ChatMessage[]): string {
  return messages
    .filter((m) => m.role === 'user')
    .map((m) => m.text)
    .join(' ')
    .trim()
}

function lastUserTextOf(messages: ChatMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'user') return messages[i].text
  }
  return ''
}

// Returns every specific category whose keywords appear in the text - a
// message can legitimately match more than one (e.g. "the printer won't
// connect to the network").
function detectCategoryMatches(text: string): Array<'printer' | 'login' | 'network'> {
  return (['printer', 'login', 'network'] as const).filter((category) => CATEGORY_RULES[category].test(text))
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
    if (!hasMinimumContent(text)) {
      return {
        status: 'need_more',
        question: 'Could you give me a few more details about what\'s happening?',
      }
    }

    // Silently picking whichever category comes first in a fixed check
    // order would guess when the text is genuinely ambiguous (mentions both
    // printer and network, say). Instead: if the *whole* conversation is
    // ambiguous, ask - but first check whether the most recent user message
    // alone already narrows it down (e.g. a direct reply to that question),
    // so the conversation can actually converge instead of asking forever.
    const allMatches = detectCategoryMatches(text)
    let category: Category
    if (allMatches.length > 1) {
      const lastMatches = detectCategoryMatches(lastUserTextOf(messages))
      if (lastMatches.length === 1) {
        category = lastMatches[0]
      } else {
        return { status: 'need_more', question: `This could be about ${allMatches.join(' or ')} - which is it?` }
      }
    } else {
      category = allMatches[0] ?? 'general'
    }

    return { status: 'ready', fields: { category, description: text, affectedScope: scope } }
  },
}

// Anti-hallucination guard: recomputes evidence from the raw conversation
// text independently of whatever the LLMGate claims, so it catches a gate
// that fabricates fields it was never given (or is over-confident about
// thin/ambiguous input).
export function isGrounded(fields: ExtractedFields, rawUserText: string): boolean {
  const text = rawUserText.toLowerCase()

  if (!hasMinimumContent(rawUserText)) return false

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

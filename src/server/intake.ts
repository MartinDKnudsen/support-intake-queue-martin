// LLM-driven intake gate. Takes free-text conversation turns, asks the
// LLMGate whether there's enough info, and independently re-verifies
// ("grounds") any fields it claims are ready before trusting them - so a
// gate that hallucinates a field never reaches ticket creation.

import { StubLLM, isGrounded, type ChatMessage, type ExtractedFields, type LLMGate } from './llm.ts'

export type AssessResult =
  | { status: 'ready'; gathered: ExtractedFields }
  | { status: 'need_more'; question: string }

export async function assess(messages: ChatMessage[], gate: LLMGate = StubLLM): Promise<AssessResult> {
  const rawUserText = messages
    .filter((m) => m.role === 'user')
    .map((m) => m.text)
    .join(' ')
    .trim()

  const extraction = await gate.extract(messages)

  if (extraction.status === 'need_more') {
    return { status: 'need_more', question: extraction.question }
  }

  if (!isGrounded(extraction.fields, rawUserText)) {
    return {
      status: 'need_more',
      question: "I couldn't confirm that from what you've told me - could you describe the issue again in your own words?",
    }
  }

  return { status: 'ready', gathered: extraction.fields }
}

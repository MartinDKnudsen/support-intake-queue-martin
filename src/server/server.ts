import { createServer } from 'node:http'
import { assess } from './intake.ts'
import type { ChatMessage } from './llm.ts'
import { prioritize, slaFor, assign } from './queue.ts'
import { insertTicket, listTickets } from './db.ts'

const PORT = 3000
const MAX_BODY_BYTES = 1_000_000

// Thrown for anything wrong with the request itself, so the top-level
// handler can turn it into a 400 instead of a 500 or a hung connection.
class BadRequestError extends Error {}

function json(res: import('node:http').ServerResponse, status: number, body: unknown) {
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type',
  })
  res.end(JSON.stringify(body))
}

async function readBody(req: import('node:http').IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const c of req) {
    size += (c as Buffer).length
    if (size > MAX_BODY_BYTES) throw new BadRequestError('request body too large')
    chunks.push(c as Buffer)
  }
  if (chunks.length === 0) return {}
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new BadRequestError('invalid JSON body')
  }
}

function isChatMessage(m: unknown): m is ChatMessage {
  return (
    typeof m === 'object' &&
    m !== null &&
    ((m as Record<string, unknown>).role === 'user' || (m as Record<string, unknown>).role === 'bot') &&
    typeof (m as Record<string, unknown>).text === 'string'
  )
}

function readMessages(body: unknown): ChatMessage[] {
  if (typeof body !== 'object' || body === null) {
    throw new BadRequestError('request body must be a JSON object')
  }
  const messages = (body as Record<string, unknown>).messages
  if (!Array.isArray(messages) || !messages.every(isChatMessage)) {
    throw new BadRequestError('"messages" must be an array of { role: "user"|"bot", text: string }')
  }
  return messages
}

const server = createServer(async (req, res) => {
  try {
    if (req.method === 'OPTIONS') return json(res, 204, {})

    if (req.method === 'GET' && req.url === '/tickets') {
      return json(res, 200, listTickets())
    }

    // POST /intake { messages } -> either a follow-up question or a created ticket.
    if (req.method === 'POST' && req.url === '/intake') {
      const body = await readBody(req)
      const messages = readMessages(body)
      const result = await assess(messages)
      if (result.status === 'need_more') {
        return json(res, 200, { status: 'need_more', question: result.question })
      }
      const g = result.gathered
      const priority = prioritize({ description: g.description, affectedScope: g.affectedScope })
      const ticket = insertTicket({
        category: g.category,
        description: g.description,
        affectedScope: g.affectedScope,
        priority,
        assignedTo: assign(g.category),
        slaMinutes: slaFor(priority),
      })
      return json(res, 201, { status: 'created', ticket })
    }

    json(res, 404, { error: 'not found' })
  } catch (err) {
    if (err instanceof BadRequestError) {
      return json(res, 400, { error: err.message })
    }
    console.error('unhandled error handling request:', err)
    json(res, 500, { error: 'internal server error' })
  }
})

server.listen(PORT, () => console.log(`API on http://localhost:${PORT}`))

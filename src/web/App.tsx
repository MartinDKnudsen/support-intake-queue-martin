import { useEffect, useState } from 'react'

const API = 'http://localhost:3000'

type Ticket = {
  id: number
  category: string
  description: string
  affected_scope: string
  priority: string
  assigned_to: string
  sla_minutes: number
  status: string
}

type ChatMessage = { role: 'user' | 'bot'; text: string }

// Free-text chat intake: the backend LLM gate decides whether there's enough
// info or asks its own targeted follow-up (see src/server/llm.ts).
export function App() {
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [input, setInput] = useState('')
  const [lastCreated, setLastCreated] = useState<Ticket | null>(null)
  const [tickets, setTickets] = useState<Ticket[]>([])

  async function loadTickets() {
    const res = await fetch(`${API}/tickets`)
    setTickets(await res.json())
  }
  useEffect(() => {
    loadTickets()
  }, [])

  async function submit() {
    if (input.trim() === '') return
    const nextMessages: ChatMessage[] = [...messages, { role: 'user', text: input }]
    setMessages(nextMessages)
    setInput('')

    const res = await fetch(`${API}/intake`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: nextMessages }),
    })
    const data = await res.json()
    if (data.status === 'need_more') {
      setMessages([...nextMessages, { role: 'bot', text: data.question }])
    } else {
      setLastCreated(data.ticket)
      setMessages([])
      loadTickets()
    }
  }

  return (
    <main style={{ fontFamily: 'system-ui', maxWidth: 640, margin: '2rem auto' }}>
      <h1>Support intake</h1>

      {lastCreated && (
        <p>
          Ticket #{lastCreated.id} created ({lastCreated.priority}, {lastCreated.assigned_to})
        </p>
      )}

      <div style={{ display: 'grid', gap: 4, marginBottom: 8 }}>
        {messages.map((m, i) => (
          <p key={i} style={{ margin: 0 }}>
            <strong>{m.role === 'user' ? 'You' : 'Bot'}:</strong> {m.text}
          </p>
        ))}
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 8, maxWidth: 480 }}>
        <input
          placeholder="Describe your issue..."
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && submit()}
        />
        <button onClick={submit}>Send</button>
      </div>

      <h2>Queue</h2>
      <ul>
        {tickets.map((t) => (
          <li key={t.id}>
            #{t.id} [{t.priority}] {t.category}: {t.description} - {t.assigned_to} (SLA {t.sla_minutes}m)
          </li>
        ))}
      </ul>
    </main>
  )
}

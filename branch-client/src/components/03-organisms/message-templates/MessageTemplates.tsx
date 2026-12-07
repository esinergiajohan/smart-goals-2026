import { useMemo, useState } from 'react'
import type { MessageTemplate, TemplateStage } from '../../../types/agents.ts'
import { fillTemplate, greeting, templateVariables } from '../../../utils/agents.ts'
import { Button } from '../../01-atoms/button/Button.tsx'
import { Input } from '../../01-atoms/input/Input.tsx'
import './message-templates.scss'

const STAGE_LABEL: Record<TemplateStage, string> = {
  first_response: '1 · Primera respuesta',
  completed: '2 · Trabajo completado',
  prod_approval: '3 · Autorización a producción',
  internal_final: 'Nota: comentario final',
  internal_blocked_deploy: 'Nota: bloqueado para despliegue',
  internal_blocked_customer: 'Nota: espera del cliente',
}

interface MessageTemplatesProps {
  templates: MessageTemplate[]
  onSave: (slug: string, title: string, body: string) => Promise<boolean>
}

export function MessageTemplates({ templates, onSave }: MessageTemplatesProps) {
  const ordered = useMemo(() => [...templates].sort((a, b) => Object.keys(STAGE_LABEL).indexOf(a.stage) - Object.keys(STAGE_LABEL).indexOf(b.stage)), [templates])
  const [slug, setSlug] = useState<string>()
  const [values, setValues] = useState<Record<string, string>>({})
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [copied, setCopied] = useState(false)
  const current = ordered.find((item) => item.slug === slug) ?? ordered[0]

  if (!current) return null
  const variables = templateVariables(current.body).filter((name) => name !== 'saludo')
  const text = fillTemplate(current.body, { saludo: greeting(), ...values })
  const pending = templateVariables(text)

  const copy = async () => {
    await navigator.clipboard.writeText(text)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  const save = async () => {
    if (await onSave(current.slug, current.title, draft)) setEditing(false)
  }

  return (
    <section className="message-templates" aria-label="Mensajes para el cliente">
      <div role="tablist" aria-label="Plantillas" className="message-templates__tabs">
        {ordered.map((item) => (
          <button key={item.slug} type="button" role="tab" aria-selected={item.slug === current.slug} className="message-templates__tab" onClick={() => { setSlug(item.slug); setEditing(false) }}>
            {STAGE_LABEL[item.stage]}
          </button>
        ))}
      </div>
      <div className="message-templates__body">
        <div className="message-templates__fields">
          <h3>{current.title}</h3>
          {variables.map((name) => (
            <label key={name} className="message-templates__field">
              <span>{name.replace(/_/g, ' ')}</span>
              <Input value={values[name] ?? ''} onChange={(event) => setValues((state) => ({ ...state, [name]: event.target.value }))} />
            </label>
          ))}
          {variables.length === 0 && <p className="message-templates__hint">Esta plantilla no necesita datos.</p>}
          <p className="message-templates__hint">El saludo se ajusta a la hora. Es un borrador: revísalo antes de responder al cliente.</p>
        </div>
        <div className="message-templates__preview">
          {editing ? (
            <>
              <label className="visually-hidden" htmlFor="template-draft">Texto de la plantilla</label>
              <textarea id="template-draft" rows={14} value={draft} onChange={(event) => setDraft(event.target.value)} />
              <div className="message-templates__actions">
                <Button variant="success" onClick={save}>Guardar plantilla</Button>
                <Button variant="ghost" onClick={() => setEditing(false)}>Cancelar</Button>
              </div>
            </>
          ) : (
            <>
              <pre>{text}</pre>
              {pending.length > 0 && <p className="message-templates__hint">Falta completar: {pending.join(', ')}</p>}
              <div className="message-templates__actions">
                <Button variant="success" onClick={copy}>{copied ? 'Copiado' : 'Copiar mensaje'}</Button>
                <Button onClick={() => { setDraft(current.body); setEditing(true) }}>Editar plantilla</Button>
              </div>
            </>
          )}
        </div>
      </div>
    </section>
  )
}

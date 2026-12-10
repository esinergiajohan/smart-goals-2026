import { and, eq } from 'drizzle-orm'
import type { AgentKind, TemplateStage } from '../src/types/agents.ts'
import type { Db } from './db/client.ts'
import { agents, messageTemplates } from './db/schema.ts'

interface AgentSeed {
  slug: string
  name: string
  role: string
  definition: string
  kind: AgentKind
  color: string
}

const AGENT_SEEDS: AgentSeed[] = [
  { slug: 'arriero', name: 'Arriero', role: 'Orquestador', definition: 'drupal-orchestrator', kind: 'lead', color: '#34d399' },
  { slug: 'baquiano', name: 'Baquiano', role: 'Orquestador', definition: 'drupal-orchestrator', kind: 'lead', color: '#38bdf8' },
  { slug: 'capataz', name: 'Capataz', role: 'Orquestador', definition: 'drupal-orchestrator', kind: 'lead', color: '#fbbf24' },
  { slug: 'sabueso', name: 'Sabueso', role: 'Explorador de contrib', definition: 'drupal-contrib-scout', kind: 'specialist', color: '#c084fc' },
  { slug: 'trazo', name: 'Trazo', role: 'Arquitecto', definition: 'drupal-architect', kind: 'specialist', color: '#818cf8' },
  { slug: 'forja', name: 'Forja', role: 'Desarrollador', definition: 'drupal-developer', kind: 'specialist', color: '#fb923c' },
  { slug: 'centinela', name: 'Centinela', role: 'Auditor de borde y caché', definition: 'drupal-edge-auditor', kind: 'specialist', color: '#f87171' },
  { slug: 'ensayo', name: 'Ensayo', role: 'QA', definition: 'drupal-qa', kind: 'specialist', color: '#2dd4bf' },
  { slug: 'cronista', name: 'Cronista', role: 'Documentación técnica', definition: 'drupal-tech-documenter', kind: 'specialist', color: '#e879f9' },
  { slug: 'relevo', name: 'Relevo', role: 'Actualizaciones', definition: 'drupal-updater', kind: 'specialist', color: '#a3e635' },
  { slug: 'cuenta', name: 'Cuenta', role: 'Costos AWS', definition: 'drupal-aws-ops', kind: 'specialist', color: '#facc15' },
  { slug: 'titiritero', name: 'Titiritero', role: 'Pruebas E2E', definition: 'drupal-playwright', kind: 'specialist', color: '#f472b6' },
  { slug: 'portero', name: 'Portero', role: 'Recepcionista', definition: 'recepcionista', kind: 'ops', color: '#94a3b8' },
  { slug: 'todero', name: 'Todero', role: 'Revisor de estados', definition: 'todero', kind: 'ops', color: '#f97316' },
  { slug: 'estimator', name: 'Estimator', role: 'Estimador de tickets', definition: 'drupal-estimator', kind: 'ops', color: '#22d3ee' },
]

interface TemplateSeed {
  slug: string
  stage: TemplateStage
  title: string
  body: string
}

const TEMPLATE_SEEDS: TemplateSeed[] = [
  {
    slug: 'primera-respuesta',
    stage: 'first_response',
    title: 'Primera respuesta (cubre el SLA)',
    body: `{{saludo}}.

Hemos recibido la solicitud y daremos prioridad a la revisión del comportamiento reportado y, una vez identificada la causa, procederemos con las acciones correspondientes.

Les mantendremos informados sobre los avances.

Cordialmente,
Johan Riascos`,
  },
  {
    slug: 'trabajo-completado',
    stage: 'completed',
    title: 'Trabajo completado',
    body: `{{saludo}}.

Ya identificamos la causa de lo reportado: {{causa}}

La solución ya está implementada y probada en nuestro entorno local. Estamos haciendo unas validaciones adicionales antes de enviarla al ambiente de Staging. Después la pasaremos a producción y les confirmaremos aquí mismo cuando esté disponible.

Quedamos atentos a cualquier inquietud.

Cordialmente,
Johan Riascos`,
  },
  {
    slug: 'comentario-final',
    stage: 'internal_final',
    title: 'Nota interna: comentario final (listo para desplegar)',
    body: `Comentario final: todo listo para desplegar

Estado: resuelto y probado en Staging con evidencia.
Esperando aprobación de: {{aprobador}}
Ramas / PR: {{ramas}}
Pasos de despliegue: {{pasos}}`,
  },
  {
    slug: 'bloqueado-despliegue',
    stage: 'internal_blocked_deploy',
    title: 'Nota interna: completado en Staging, bloqueado para despliegue',
    body: `Completado en Staging, bloqueado para despliegue

Motivo: {{motivo}}
Depende de: {{dependencias}}
Quién lo resuelve: {{responsable}}`,
  },
  {
    slug: 'bloqueado-cliente',
    stage: 'internal_blocked_customer',
    title: 'Nota interna: bloqueado, esperando información del cliente',
    body: `Bloqueado: esperando información del cliente

Se le pidió: {{pedido}}
Desde: {{fecha}}`,
  },
  {
    slug: 'autorizacion-produccion',
    stage: 'prod_approval',
    title: 'Solicitud de autorización para producción',
    body: `{{saludo}}.

La solución de {{ticket}} ya está desplegada en el ambiente de Staging y lista para su validación: {{enlace}}

Por favor confírmenos si todo está conforme y si autorizan el paso a producción. Una vez recibamos su autorización, programaremos el despliegue y les avisaremos aquí mismo cuando esté disponible.

Quedamos atentos.

Cordialmente,
Johan Riascos`,
  },
]

export const seedAgentDefaults = (db: Db) => {
  const now = new Date().toISOString()
  const knownAgents = new Set(db.select().from(agents).all().map((row) => row.slug))
  const missingAgents = AGENT_SEEDS.filter((seed) => !knownAgents.has(seed.slug))
  if (missingAgents.length) db.insert(agents).values(missingAgents.map((seed) => ({ ...seed, createdAt: now }))).run()
  db.update(agents).set({ role: 'Recepcionista' }).where(and(eq(agents.slug, 'portero'), eq(agents.role, 'Recepcionista (próximamente)'))).run()

  const knownTemplates = new Set(db.select().from(messageTemplates).all().map((row) => row.slug))
  const missingTemplates = TEMPLATE_SEEDS.filter((seed) => !knownTemplates.has(seed.slug))
  if (missingTemplates.length) db.insert(messageTemplates).values(missingTemplates.map((seed) => ({ ...seed, updatedAt: now }))).run()
}

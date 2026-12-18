import { useState } from 'react'
import { DashboardTemplate } from './components/04-templates/dashboard/DashboardTemplate.tsx'
import { ReleaseLegend } from './components/02-molecules/release-legend/ReleaseLegend.tsx'
import { DeliveryMetrics } from './components/03-organisms/delivery-metrics/DeliveryMetrics.tsx'
import { TicketColumn } from './components/03-organisms/ticket-column/TicketColumn.tsx'
import { TicketSearch } from './components/03-organisms/ticket-search/TicketSearch.tsx'
import { useRepositories } from './hooks/useRepositories.ts'
import { useTicketStatuses } from './hooks/useTicketStatuses.ts'
import { useTicketCards } from './hooks/useTicketCards.ts'
import { groupReleases } from './utils/releases.ts'

function App() {
  const {
    pendingCards,
    deployedCards,
    error,
    addCard,
    removeCard,
    setDeployed,
    setBranches,
    setFeaturedComment,
    setClosure,
    setRepository,
  } = useTicketCards()
  const { repositories, addRepository } = useRepositories()
  const statuses = useTicketStatuses([...pendingCards, ...deployedCards].map((card) => card.key))
  const [movedKey, setMovedKey] = useState<string>()
  const hasReleases = [pendingCards, deployedCards].some((cards) => groupReleases(cards).length > 0)

  const handleDeployChange = (key: string, deployed: boolean) => {
    setDeployed(key, deployed)
    setMovedKey(key)
  }

  return (
    <DashboardTemplate
      title="Jira Smart Project"
      search={<TicketSearch onSelect={addCard} />}
      legend={hasReleases && <ReleaseLegend />}
      summary={<DeliveryMetrics />}
    >
      <TicketColumn
        title="Pendientes de despliegue"
        tone="pending"
        tickets={pendingCards}
        statuses={statuses}
        repositories={repositories}
        emptyMessage="Busca un ticket arriba para crear su card."
        error={error}
        focusKey={movedKey}
        onRemove={removeCard}
        onDeployChange={handleDeployChange}
        onBranchesChange={setBranches}
        onFeaturedCommentChange={setFeaturedComment}
        onClosureChange={setClosure}
        onRepositoryChange={setRepository}
        onAddRepository={addRepository}
      />
      <TicketColumn
        title="En producción"
        tone="deployed"
        tickets={deployedCards}
        statuses={statuses}
        repositories={repositories}
        emptyMessage="Aún no hay tickets desplegados en producción."
        focusKey={movedKey}
        onRemove={removeCard}
        onDeployChange={handleDeployChange}
        onBranchesChange={setBranches}
        onFeaturedCommentChange={setFeaturedComment}
        onClosureChange={setClosure}
        onRepositoryChange={setRepository}
        onAddRepository={addRepository}
      />
    </DashboardTemplate>
  )
}

export default App

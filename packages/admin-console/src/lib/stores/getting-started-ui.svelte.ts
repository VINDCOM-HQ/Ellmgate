let checklistModalOpen = $state(false)

export function getGettingStartedUiState() {
  return {
    get checklistModalOpen() {
      return checklistModalOpen
    },
    openChecklistModal() {
      checklistModalOpen = true
    },
    closeChecklistModal() {
      checklistModalOpen = false
    },
    setChecklistModalOpen(value: boolean) {
      checklistModalOpen = value
    },
  }
}

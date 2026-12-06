<script lang="ts">
  type Sheet = {
    type: string
    v: number
    deploymentId: string
    kid: string
    publicKey: string
    privateKey: string
    createdAt: string
    checksum: string
  }

  let { sheet, confirmLabel = "Continue", embedded = false, onConfirmed }: {
    sheet: Sheet
    confirmLabel?: string
    embedded?: boolean
    onConfirmed: () => void
  } = $props()

  let stored = $state(false)
  let downloaded = $state(false)

  function download() {
    const blob = new Blob([`${JSON.stringify(sheet, null, 2)}\n`], { type: "application/json" })
    const url = URL.createObjectURL(blob)
    const link = document.createElement("a")
    link.href = url
    link.download = `ellmgate-recovery-key-${sheet.deploymentId}.json`
    link.click()
    URL.revokeObjectURL(url)
    downloaded = true
  }

  function print() {
    window.print()
  }
</script>

<section class="recovery-sheet" class:recovery-sheet-embedded={embedded} aria-labelledby="recovery-sheet-heading">
  <h2 id="recovery-sheet-heading">Save your deployment recovery key</h2>
  <p class="recovery-sheet-lead">
    This key is shown once and is not stored by the console. Keep it offline (printed in a safe, or on removable
    media). You need it to rebuild this console without re-enrolling every device. Anyone holding it can endorse a
    console for this deployment.
  </p>

  <dl class="recovery-sheet-fields">
    <div class="recovery-sheet-field">
      <dt>Deployment ID</dt>
      <dd>{sheet.deploymentId}</dd>
    </div>
    <div class="recovery-sheet-field">
      <dt>Recovery key ID</dt>
      <dd>{sheet.kid}</dd>
    </div>
    <div class="recovery-sheet-field">
      <dt>Private key</dt>
      <dd class="recovery-sheet-secret">{sheet.privateKey}</dd>
    </div>
    <div class="recovery-sheet-field">
      <dt>Public key</dt>
      <dd>{sheet.publicKey}</dd>
    </div>
    <div class="recovery-sheet-field">
      <dt>Created</dt>
      <dd>{sheet.createdAt}</dd>
    </div>
    <div class="recovery-sheet-field">
      <dt>Checksum</dt>
      <dd>{sheet.checksum}</dd>
    </div>
  </dl>

  <div class="recovery-sheet-actions">
    <button type="button" class="recovery-sheet-button" onclick={download}>
      {downloaded ? "Downloaded" : "Download recovery key"}
    </button>
    <button type="button" class="recovery-sheet-button" onclick={print}>Print</button>
  </div>

  <label class="recovery-sheet-confirm">
    <input type="checkbox" bind:checked={stored} />
    <span>I have stored the recovery key offline and understand it cannot be shown again.</span>
  </label>

  <button type="button" class="recovery-sheet-primary" disabled={!stored} onclick={onConfirmed}>
    {confirmLabel}
  </button>
</section>

<style>
  .recovery-sheet {
    display: flex;
    flex-direction: column;
    gap: 1rem;
    padding: 1.25rem;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--card);
    color: var(--card-foreground);
  }

  .recovery-sheet-embedded {
    padding: 0;
    border: none;
    background: transparent;
  }

  .recovery-sheet h2 {
    margin: 0;
    font-size: 1.125rem;
  }

  .recovery-sheet-lead {
    margin: 0;
    font-size: 0.875rem;
    color: var(--muted-foreground);
    line-height: 1.5;
  }

  .recovery-sheet-fields {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
    margin: 0;
    font-size: 0.8125rem;
  }

  .recovery-sheet-field {
    display: flex;
    flex-direction: column;
    gap: 0.125rem;
    min-width: 0;
  }

  .recovery-sheet-fields dt {
    font-size: 0.75rem;
    color: var(--muted-foreground);
  }

  .recovery-sheet-fields dd {
    margin: 0;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    overflow-wrap: anywhere;
  }

  .recovery-sheet-secret {
    padding: 0.375rem 0.5rem;
    border-radius: calc(var(--radius) - 2px);
    background: var(--muted);
    color: var(--foreground);
  }

  .recovery-sheet-actions {
    display: flex;
    gap: 0.5rem;
    flex-wrap: wrap;
  }

  .recovery-sheet-button {
    flex: 1 1 10rem;
    padding: 0.5rem 0.875rem;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--secondary);
    color: var(--secondary-foreground);
    cursor: pointer;
  }

  .recovery-sheet-confirm {
    display: flex;
    gap: 0.5rem;
    align-items: flex-start;
    font-size: 0.8125rem;
  }

  .recovery-sheet-primary {
    padding: 0.625rem 1rem;
    border: none;
    border-radius: var(--radius);
    background: var(--primary);
    color: var(--primary-foreground);
    font-weight: 600;
    cursor: pointer;
  }

  .recovery-sheet-primary:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  @media print {
    :global(body *) {
      visibility: hidden;
    }

    .recovery-sheet,
    .recovery-sheet :global(*) {
      visibility: visible;
    }

    .recovery-sheet {
      position: absolute;
      inset: 0;
      border: none;
    }

    .recovery-sheet-actions,
    .recovery-sheet-confirm,
    .recovery-sheet-primary {
      display: none;
    }
  }
</style>

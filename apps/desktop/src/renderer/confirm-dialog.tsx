import { useSyncExternalStore } from 'react'
import { Button } from '@clef/desktop-ui'
import { t } from './language'

type Options = {
  title: string
  message?: string
  confirmLabel?: string
  cancelLabel?: string
  tone?: 'primary' | 'danger'
}

const queue: (Options & { resolve(value: boolean): void })[] = []
let refresh: (() => void) | undefined
function subscribe(listener: () => void) {
  refresh = listener
  return () => { refresh = undefined }
}

function enqueue(options: Options) {
  return new Promise<boolean>(resolve => {
    queue.push({ ...options, resolve })
    refresh?.()
  })
}

export function confirmModal(options: Options) {
  return enqueue({ cancelLabel: t('取消', 'Cancel'), ...options })
}

export async function alertModal(options: Options) {
  await enqueue(options)
}

export function ConfirmDialogHost() {
  const item = useSyncExternalStore(subscribe, () => queue[0])
  if (!item) return null
  function finish(result: boolean) {
    queue.shift()
    item.resolve(result)
    refresh?.()
  }
  return <dialog className="clef-modal" aria-labelledby="clef-modal-title" aria-describedby={item.message ? 'clef-modal-message' : undefined}
    ref={node => {
      if (!node) return
      node.showModal()
      return () => node.close()
    }}
    onCancel={e => { e.preventDefault(); e.stopPropagation(); finish(false) }}>
    <h2 id="clef-modal-title">{item.title}</h2>
    {item.message && <p id="clef-modal-message">{item.message}</p>}
    <footer>
      {item.cancelLabel && <Button onClick={() => finish(false)}>{item.cancelLabel}</Button>}
      <Button tone={item.tone ?? 'primary'} onClick={() => finish(true)}>{item.confirmLabel ?? t('确定', 'OK')}</Button>
    </footer>
  </dialog>
}

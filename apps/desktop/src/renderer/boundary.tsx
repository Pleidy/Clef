import { Component, type ErrorInfo, type ReactNode } from 'react'
import { Button } from '@clef/desktop-ui'
import { t } from './language'

export class Boundary extends Component<{ children: ReactNode; home?(): void }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  componentDidCatch(error: Error, info: ErrorInfo) {
    void window.clef.pageError(error.name, info.componentStack ?? '')
  }
  render() {
    if (!this.state.failed) return this.props.children
    return <section role="alert" className="page-error">
      <h2>{t('这一页出错了', 'This page ran into an error')}</h2>
      <div className="flex">
        <Button tone="primary" onClick={() => this.setState({ failed: false })}>{t('重试', 'Retry')}</Button>
        <Button onClick={() => {
          if (this.props.home) this.props.home()
          else { localStorage.removeItem('reading'); window.location.reload() }
        }}>{t('返回总览', 'Back to overview')}</Button>
      </div>
    </section>
  }
}

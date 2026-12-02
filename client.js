/**
 * dsh-mmd-pet — client half.
 *
 * Registers one right-sidebar tab type whose body is an <iframe> pointing at the
 * host's /mmd-pet/stage shell, plus two small entry points (sidebar footer and
 * composer dock). The iframe owns all rendering; this half only forwards the
 * session's run state so the character can react to it.
 */
window.__ModuleLoader__.load({
  id: 'dsh-mmd-pet',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const TYPE_ID = 'dsh-mmd-pet'
    const KIND = 'mmd-pet'
    const TITLE = '千咲'
    const DEFAULT_MODEL = 'chisa-swim'
    const STAGE_VERSION = 5

    const BUTTON_STYLE = {
      display: 'inline-flex',
      alignItems: 'center',
      gap: 6,
      font: 'inherit',
      cursor: 'pointer',
      color: 'inherit',
      background: 'transparent',
      border: '1px solid var(--dsw-color-border, rgba(127,127,127,.28))',
    }
    const FOOTER_STYLE = { ...BUTTON_STYLE, width: '100%', padding: '6px 10px', borderRadius: 8 }
    const DOCK_STYLE = { ...BUTTON_STYLE, padding: '2px 10px', borderRadius: 999, fontSize: 12 }

    /** A session status row → the mood the stage understands. */
    function moodOf(status) {
      if (!status) return 'idle'
      if (status.pendingInteraction) return 'waiting'
      if (status.running) return 'thinking'
      if (status.completionFailed) return 'error'
      if (status.completionUnread) return 'done'
      return 'idle'
    }

    function PetButton({ variant, onOpen }) {
      const style = variant === 'footer' ? FOOTER_STYLE : DOCK_STYLE
      return h('button', {
        type: 'button',
        title: TITLE,
        onClick: onOpen,
        style,
      }, h('span', { 'aria-hidden': true }, '🎎'), h('span', null, TITLE))
    }

    function Stage(props) {
      const ref = React.useRef(null)
      const read = props && typeof props.useSessionStatus === 'function' ? props.useSessionStatus : null
      const sessionId = props && props.sessionId

      // The hook must be called unconditionally; tolerate either a selector hook
      // (returns the picked value) or a plain snapshot hook (returns the map).
      let status
      try {
        const raw = read ? read(map => (sessionId ? map.get(sessionId) : undefined)) : undefined
        status = raw instanceof Map ? (sessionId ? raw.get(sessionId) : undefined) : raw
      } catch (error) {
        void error
      }

      const push = React.useCallback(() => {
        const frame = ref.current
        if (frame && frame.contentWindow) {
          frame.contentWindow.postMessage({ type: 'mmd-pet:mood', value: moodOf(status) }, '*')
        }
      }, [status])

      React.useEffect(() => { push() }, [push])

      React.useEffect(() => {
        const url = `/mmd-pet/api/ping?stage=mounted&session=${encodeURIComponent(sessionId || '')}&v=${STAGE_VERSION}`
        fetch(url, { cache: 'no-store' }).catch(() => {})
      }, [])

      return h('iframe', {
        ref,
        src: `/mmd-pet/stage/index.html?model=${encodeURIComponent(DEFAULT_MODEL)}&v=${STAGE_VERSION}`,
        title: TITLE,
        allow: 'autoplay',
        onLoad: push,
        onError: () => {
          fetch(`/mmd-pet/api/ping?error=iframe-onerror&v=${STAGE_VERSION}`, { cache: 'no-store' }).catch(() => {})
        },
        style: {
          width: '100%',
          height: '100%',
          minHeight: 280,
          border: '0',
          display: 'block',
          backgroundColor: 'transparent',
        },
      })
    }

    return {
      inject: ['slots', 'layout', 'sidebarRight', 'sidebarRightTabs'],
      apply(ctx) {
        const openPet = () => {
          try {
            ctx.layout.openRightbar(true, false)
          } catch (error) {
            void error
          }
          try {
            ctx.sidebarRight.openTab(KIND)
          } catch (error) {
            void error
          }
        }

        ctx.effect(() => ctx.sidebarRightTabs.register({
          id: TYPE_ID,
          kind: KIND,
          multiple: false,
          keepMounted: true,
          title: () => TITLE,
          guide: [{
            id: 'mmd-pet',
            order: 30,
            title: () => TITLE,
            description: () => 'MMD 伙伴：待机、跟随、点一下有反应',
          }],
        }), 'mmd-pet: tab type')

        ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
          name: 'sidebar.right.pane.tab',
          key: TYPE_ID,
        }, Stage)), 'mmd-pet: tab body')

        ctx.effect(() => ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
          name: 'sidebar.footer.action',
          id: 'mmd-pet',
          order: 40,
          label: () => TITLE,
        }, function FooterEntry() { return h(PetButton, { variant: 'footer', onOpen: openPet }) })), 'mmd-pet: footer action')

        ctx.effect(() => ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
          name: 'conversation.composer.dock',
          id: 'mmd-pet',
          order: 60,
        }, function DockEntry() { return h(PetButton, { variant: 'dock', onOpen: openPet }) })), 'mmd-pet: composer dock')

        // Open once per browser session so the pet is discoverable without hunting.
        ctx.effect(() => {
          const timer = setTimeout(() => {
            try {
              if (sessionStorage.getItem('mmd-pet:auto-opened')) return
              sessionStorage.setItem('mmd-pet:auto-opened', '1')
              openPet()
            } catch (error) {
              void error
            }
          }, 1200)
          return () => clearTimeout(timer)
        }, 'mmd-pet: first-open')
      },
    }
  },
})

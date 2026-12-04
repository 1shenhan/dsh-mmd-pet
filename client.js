/**
 * dsh-mmd-pet — client half.
 *
 * Registers one right-sidebar tab type whose body is an <iframe> pointing at the
 * host's /mmd-pet/stage shell, plus two small entry points (sidebar footer and
 * composer dock). The iframe owns all rendering; this half forwards the
 * session's run state, surfaces load errors, and pauses the stage while the tab
 * is hidden.
 */
window.__ModuleLoader__.load({
  id: 'dsh-mmd-pet',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const TYPE_ID = 'dsh-mmd-pet'
    const KIND = 'mmd-pet'
    const NS = 'dsh-mmd-pet'
    const DEFAULT_MODEL = 'chisa-swim'
    const STAGE_VERSION = 6

    // Used when the host has no locale service, or a key is missing from it.
    const FALLBACK = {
      'sidebar.title': '千咲',
      'sidebar.guide': 'MMD 伙伴：待机、跟随、点一下有反应',
      'footer.label': 'Pet',
      'dock.label': 'Pet',
      'pet.open': '打开 MMD 伙伴',
      'mode.pet': '伙伴',
      'studio.label': '制作台',
      'studio.open': '打开 PMX 制作台：改表情、物理、VMD，保存回 .pmx',
      'stage.error': '模型没有加载出来。检查插件配置里的 root 是否指向放 models.json 的目录。',
      'stage.timeout': '面板一直没有响应。可能是插件宿主半没有加载（重启一次 DSH），或模型文件太大还在读。',
    }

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

    /** Translate through the host locale, falling back to the built-in strings. */
    function makeTranslator(ctx) {
      let bound = null
      try {
        if (ctx && ctx.locale && typeof ctx.locale.bind === 'function') bound = ctx.locale.bind(NS)
      } catch (error) {
        void error
      }
      return function t(key) {
        if (bound) {
          try {
            const value = bound(key)
            if (typeof value === 'string' && value) return value
          } catch (error) {
            void error
          }
        }
        return FALLBACK[key] || key
      }
    }

    /** A session status row → the mood the stage understands. */
    function moodOf(status) {
      if (!status) return 'idle'
      if (status.pendingInteraction) return 'waiting'
      if (status.running) return 'thinking'
      if (status.completionFailed) return 'error'
      if (status.completionUnread) return 'done'
      return 'idle'
    }

    return {
      inject: ['slots', 'layout', 'sidebarRight', 'sidebarRightTabs'],
      apply(ctx) {
        const t = makeTranslator(ctx)
        const TITLE = () => t('sidebar.title')

        function PetButton({ variant, onOpen, label }) {
          const style = variant === 'footer' ? FOOTER_STYLE : DOCK_STYLE
          return h('button', {
            type: 'button',
            title: label,
            onClick: onOpen,
            style,
          }, h('span', { 'aria-hidden': true }, '🎎'), h('span', null, label))
        }

        function Stage(props) {
          const ref = React.useRef(null)
          const read = props && typeof props.useSessionStatus === 'function' ? props.useSessionStatus : null
          const sessionId = props && props.sessionId
          const [failure, setFailure] = React.useState('')
          const [onScreen, setOnScreen] = React.useState(true)
          const [mode, setMode] = React.useState('stage')
          const [features, setFeatures] = React.useState({ twoD: false })
          const modelRef = React.useRef(DEFAULT_MODEL)
          const featuresRef = React.useRef({ twoD: false })

          // 2D companion is experimental: the host only enables it when the
          // profile sets `twoD: true`, so the mode bar stays two-faced by default.
          React.useEffect(() => {
            let alive = true
            fetch('/mmd-pet/api/manifest', { cache: 'no-store' })
              .then(response => (response.ok ? response.json() : null))
              .then(data => {
                if (!alive || !data || !data.features) return
                const next = { twoD: data.features.twoD === true }
                featuresRef.current = next
                setFeatures(next)
              })
              .catch(() => {})
            return () => { alive = false }
          }, [])

          // The tab host can tell us whether this tab is the visible one; when it
          // cannot, we watch the iframe with an IntersectionObserver instead.
          let tabInfo = null
          try {
            tabInfo = props && typeof props.useTabInfo === 'function' ? props.useTabInfo() : null
          } catch (error) {
            void error
          }
          const tabActive = tabInfo && typeof tabInfo === 'object' && 'active' in tabInfo
            ? tabInfo.active !== false
            : null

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
            if (mode === 'studio') return
            const frame = ref.current
            if (frame && frame.contentWindow) {
              frame.contentWindow.postMessage({ type: 'mmd-pet:mood', value: moodOf(status) }, '*')
            }
          }, [status, mode])

          React.useEffect(() => { push() }, [push])

          React.useEffect(() => {
            const url = `/mmd-pet/api/ping?stage=mounted&session=${encodeURIComponent(sessionId || '')}&v=${STAGE_VERSION}`
            fetch(url, { cache: 'no-store' }).catch(() => {})
          }, [])

          // An iframe that 404s stays blank and fires no error event, so a broken
          // host half used to look like a white panel. Say something instead.
          React.useEffect(() => {
            if (mode !== 'stage') {
              setFailure('')
              return undefined
            }
            const timer = setTimeout(() => setFailure(t('stage.timeout')), 25000)
            return () => clearTimeout(timer)
          }, [mode])

          // The stage reports ready / error back through postMessage. Errors used to
          // be swallowed here, so a broken model folder looked like a blank page.
          React.useEffect(() => {
            const onMessage = event => {
              const frame = ref.current
              if (!frame || !frame.contentWindow || event.source !== frame.contentWindow) return
              const data = event.data
              if (!data || typeof data !== 'object') return
              if (data.type === 'mmd-pet:error') {
                setFailure(String(data.message || 'error'))
                fetch(`/mmd-pet/api/ping?stage=error&v=${STAGE_VERSION}`, { cache: 'no-store' }).catch(() => {})
              } else if (data.type === 'mmd-pet:ready') {
                if (typeof data.id === 'string' && data.id) modelRef.current = data.id
                setFailure('')
              } else if (data.type === 'mmd-pet:model') {
                if (typeof data.id === 'string' && data.id) modelRef.current = data.id
              } else if (data.type === 'mmd-pet:mode') {
                setMode(data.value === 'studio'
                  ? 'studio'
                  : data.value === '2d' && featuresRef.current.twoD ? '2d' : 'stage')
              }
            }
            window.addEventListener('message', onMessage)
            return () => window.removeEventListener('message', onMessage)
          }, [])

          React.useEffect(() => {
            if (tabActive !== null) return undefined
            // Re-observe when the mode (and therefore the iframe) changes: the
            // removed iframe used to report "not intersecting" and freeze the
            // next mode's page with a stale pause message.
            setOnScreen(true)
            const frame = ref.current
            if (!frame || typeof IntersectionObserver !== 'function') return undefined
            const observer = new IntersectionObserver(entries => {
              for (const entry of entries) setOnScreen(entry.isIntersecting)
            }, { threshold: 0.01 })
            observer.observe(frame)
            return () => observer.disconnect()
          }, [tabActive, mode])

          // Hidden tab: tell the stage to stop its render loop (WebGL keeps burning
          // GPU otherwise, because the iframe stays mounted).
          const paused = tabActive === null ? !onScreen : !tabActive
          React.useEffect(() => {
            // Only the 3D stage needs the pause hint; the studio and the 2D
            // driver manage their own loops.
            if (mode !== 'stage') return undefined
            const frame = ref.current
            if (!frame || !frame.contentWindow) return
            frame.contentWindow.postMessage({ type: 'mmd-pet:pause', value: paused }, '*')
            return undefined
          }, [paused, mode])

          // One sidebar tab, two faces: the companion and the studio.  Switching
          // remounts the iframe (the stage is a WebGL page; keeping both alive
          // would double the GPU and model memory for no benefit).
          const modelId = modelRef.current || DEFAULT_MODEL
          const frameSrc = mode === 'stage'
            ? `/mmd-pet/stage/index.html?model=${encodeURIComponent(modelId)}&v=${STAGE_VERSION}`
            : mode === 'studio'
              ? `/mmd-pet/studio/index.html?embed=1&model=${encodeURIComponent(modelId)}&v=${STAGE_VERSION}`
              : `/mmd-pet/2d/index.html?embed=1&v=${STAGE_VERSION}`

          const modeButton = (value, icon, label) => h('button', {
            key: value,
            type: 'button',
            onClick: () => setMode(value),
            title: value === 'stage' ? t('pet.open') : t('studio.open'),
            style: {
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              padding: '2px 9px',
              fontSize: 11,
              borderRadius: 6,
              cursor: 'pointer',
              color: 'inherit',
              border: '1px solid ' + (mode === value
                ? 'var(--dsw-color-accent, #7c9cff)'
                : 'var(--dsw-color-border, rgba(127,127,127,.28))'),
              background: mode === value ? 'rgba(124,156,255,.22)' : 'transparent',
            },
          }, h('span', { 'aria-hidden': true }, icon), h('span', null, label))

          const modeButtons = [
            modeButton('stage', '🎎', t('mode.pet')),
            modeButton('studio', '🛠', t('studio.label')),
          ]
          if (features.twoD) modeButtons.push(modeButton('2d', '🧸', '2D'))

          const header = h('div', {
            key: 'modebar',
            style: {
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              padding: '4px 8px',
              flex: '0 0 auto',
              borderBottom: '1px solid var(--dsw-color-border, rgba(127,127,127,.22))',
            },
          },
          ...modeButtons,
          h('span', { key: 'grow', style: { flex: '1 1 auto' } }),
          h('a', {
            key: 'full',
            href: '/mmd-pet/studio/index.html',
            target: '_blank',
            rel: 'noopener noreferrer',
            title: t('studio.open'),
            style: { fontSize: 11, color: 'inherit', opacity: 0.7, textDecoration: 'none' },
          }, '整页 ↗'))

          const children = [
            header,
            h('iframe', {
              key: mode,
              ref,
              src: frameSrc,
              title: TITLE(),
              allow: 'autoplay',
              onLoad: () => { push() },
              onError: () => {
                setFailure(t('stage.error'))
                fetch(`/mmd-pet/api/ping?error=iframe-onerror&v=${STAGE_VERSION}`, { cache: 'no-store' }).catch(() => {})
              },
              style: {
                width: '100%',
                flex: '1 1 auto',
                minHeight: 200,
                border: '0',
                display: 'block',
                backgroundColor: 'transparent',
              },
            }),
          ]
          if (failure) {
            children.push(h('div', {
              key: 'error',
              style: {
                position: 'absolute',
                left: 8,
                right: 8,
                bottom: 8,
                padding: '6px 10px',
                borderRadius: 8,
                fontSize: 12,
                lineHeight: 1.5,
                color: '#8a2b22',
                background: 'rgba(255,240,238,.96)',
                border: '1px solid rgba(196,88,72,.45)',
              },
            }, t('stage.error')))
          }

          return h('div', {
            style: { position: 'relative', display: 'flex', flexDirection: 'column', width: '100%', height: '100%' },
          }, children)
        }

        function openPet() {
          // openTab throws while the host has not mounted its session surface yet;
          // keep that exception visible to the caller so nothing is marked as done.
          ctx.sidebarRight.openTab(KIND)
          try {
            ctx.layout.openRightbar(true, false)
          } catch (error) {
            void error
          }
        }

        function openPetSafely() {
          try {
            openPet()
          } catch (error) {
            void error
          }
        }

        ctx.effect(() => ctx.sidebarRightTabs.register({
          id: TYPE_ID,
          kind: KIND,
          multiple: false,
          keepMounted: true,
          title: () => t('sidebar.title'),
          guide: [{
            id: 'mmd-pet',
            order: 30,
            title: () => t('sidebar.title'),
            description: () => t('sidebar.guide'),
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
          label: () => t('footer.label'),
        }, function FooterEntry() {
          return h(PetButton, { variant: 'footer', onOpen: openPetSafely, label: t('footer.label') })
        })), 'mmd-pet: footer action')

        ctx.effect(() => ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
          name: 'conversation.composer.dock',
          id: 'mmd-pet',
          order: 60,
        }, function DockEntry() {
          return h(PetButton, { variant: 'dock', onOpen: openPetSafely, label: t('dock.label') })
        })), 'mmd-pet: composer dock')

        // Open once per browser session so the pet is discoverable without hunting.
        // The host may not have mounted its session surface at boot, and openTab
        // throws until it has: retry a few times and only remember the open once it
        // actually worked.
        ctx.effect(() => {
          let cancelled = false
          let timer = 0
          const attempt = left => {
            if (cancelled) return
            try {
              openPet()
            } catch (error) {
              void error
              if (left > 0) timer = setTimeout(() => attempt(left - 1), 300)
              return
            }
            try {
              sessionStorage.setItem('mmd-pet:auto-opened', '1')
            } catch (error) {
              void error
            }
          }
          timer = setTimeout(() => {
            let seen = false
            try {
              seen = sessionStorage.getItem('mmd-pet:auto-opened') === '1'
            } catch (error) {
              void error
            }
            if (!seen) attempt(10)
          }, 1200)
          return () => {
            cancelled = true
            clearTimeout(timer)
          }
        }, 'mmd-pet: first-open')
      },
    }
  },
})

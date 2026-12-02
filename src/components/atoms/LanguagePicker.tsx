import { useEffect, useRef, useState } from 'react'
import { useI18n, SUPPORTED_LANGUAGES, type SupportedLanguage } from '@/i18n'
import { contentFs } from '@/utils/fontScale'
import { Etch } from '@/components/atoms/Etch'

interface Props {
  size?: 'sm' | 'md'
  showLabel?: boolean
  compact?: boolean
}

export function LanguagePicker({ size = 'sm', showLabel = true, compact = false }: Props) {
  const { lang, setLang, t } = useI18n()
  const [open, setOpen] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)

  const current = SUPPORTED_LANGUAGES.find((opt) => opt.code === lang) ?? SUPPORTED_LANGUAGES[0]

  useEffect(() => {
    if (!compact || !open) return
    function onDocClick(e: MouseEvent) {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false)
      }
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDocClick)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDocClick)
      document.removeEventListener('keydown', onKey)
    }
  }, [compact, open])

  if (compact) {
    return (
      <div ref={wrapRef} style={{ position: 'relative', display: 'inline-block' }}>
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-label={t('lang.label')}
          title={t('lang.label')}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            padding: '4px 7px',
            fontFamily: 'var(--font-mono)',
            fontSize: contentFs(9.5),
            letterSpacing: '0.06em',
            fontWeight: 500,
            color: 'var(--fg-1)',
            background: open ? 'var(--bg-3)' : 'var(--bg-inset)',
            border: '1px solid var(--edge-engrave)',
            borderRadius: 4,
            cursor: 'pointer',
            boxShadow: 'inset 0 1px 0 var(--edge-deep), inset 0 -1px 0 var(--edge-bright)',
            whiteSpace: 'nowrap',
            transition: 'background 120ms',
          }}
        >
          <span>{current.short}</span>
          <span
            aria-hidden="true"
            style={{
              fontSize: 8,
              opacity: 0.6,
              transform: open ? 'rotate(180deg)' : 'none',
              transition: 'transform 120ms',
            }}
          >
            ▾
          </span>
        </button>

        {open && (
          <div
            role="listbox"
            aria-label={t('lang.label')}
            style={{
              position: 'absolute',
              top: 'calc(100% + 6px)',
              right: 0,
              minWidth: 128,
              background: 'var(--bg-1)',
              border: '1px solid var(--edge-mid)',
              borderRadius: 4,
              boxShadow: '0 1px 0 var(--edge-bright) inset, 0 4px 14px rgba(0,0,0,0.18)',
              padding: 3,
              zIndex: 30,
            }}
          >
            {SUPPORTED_LANGUAGES.map((opt) => {
              const active = lang === opt.code
              return (
                <button
                  key={opt.code}
                  type="button"
                  role="option"
                  aria-selected={active}
                  onClick={() => {
                    setLang(opt.code as SupportedLanguage)
                    setOpen(false)
                  }}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    width: '100%',
                    padding: '6px 9px',
                    border: 'none',
                    background: active ? 'var(--bg-3)' : 'transparent',
                    cursor: 'pointer',
                    textAlign: 'left',
                    borderRadius: 3,
                    borderLeft: active ? '2px solid var(--accent)' : '2px solid transparent',
                  }}
                >
                  <span
                    style={{
                      fontFamily: 'var(--font-sans)',
                      fontSize: contentFs(11),
                      color: active ? 'var(--fg-0)' : 'var(--fg-1)',
                      fontWeight: active ? 600 : 400,
                    }}
                  >
                    {opt.label}
                  </span>
                  <span
                    style={{
                      fontFamily: 'var(--font-mono)',
                      fontSize: contentFs(9.5),
                      color: active ? 'var(--accent-bright)' : 'var(--fg-3)',
                    }}
                  >
                    {opt.short}
                  </span>
                </button>
              )
            })}
          </div>
        )}
      </div>
    )
  }

  const fontSize = size === 'sm' ? 9 : 10
  const padX = size === 'sm' ? 6 : 8
  const padY = size === 'sm' ? 3 : 4

  return (
    <div
      title={t('lang.label')}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 5,
      }}
    >
      {showLabel && <Etch>{t('lang.label').toUpperCase()}</Etch>}
      <div
        style={{
          display: 'inline-flex',
          background: 'var(--bg-inset)',
          border: '1px solid var(--edge-engrave)',
          borderRadius: 4,
          padding: 1,
          boxShadow: 'inset 0 1px 0 var(--edge-deep)',
        }}
        role="group"
        aria-label={t('lang.label')}
      >
        {SUPPORTED_LANGUAGES.map((opt) => {
          const active = lang === opt.code
          return (
            <button
              key={opt.code}
              type="button"
              onClick={() => setLang(opt.code as SupportedLanguage)}
              title={opt.label}
              style={{
                padding: `${padY}px ${padX}px`,
                background: active ? 'var(--bg-2)' : 'transparent',
                border: 'none',
                borderRadius: 2,
                fontFamily: 'var(--font-mono)',
                fontSize: contentFs(fontSize),
                letterSpacing: '0.04em',
                color: active ? 'var(--accent-bright)' : 'var(--fg-3)',
                fontWeight: active ? 600 : 400,
                cursor: 'pointer',
                boxShadow: active ? 'inset 0 1px 0 var(--bg-1)' : 'none',
                transition: 'color 120ms ease, background 120ms ease',
              }}
            >
              {opt.short}
            </button>
          )
        })}
      </div>
    </div>
  )
}

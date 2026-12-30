import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

const WRAP_STORAGE_KEY = 'minidream.codeBlock.wrap';

function readStoredWrap(defaultWrap: boolean): boolean {
  try {
    const saved = localStorage.getItem(WRAP_STORAGE_KEY);
    return saved === null ? defaultWrap : saved === '1';
  } catch {
    return defaultWrap;
  }
}

export default function CodeBlock({
  content,
  language,
  className,
  defaultWrap = false,
}: {
  content: string;
  language?: string;
  className?: string;
  defaultWrap?: boolean;
}) {
  const { t } = useTranslation();
  const [wrap, setWrap] = useState(() => readStoredWrap(defaultWrap));
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => () => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
  }, []);

  const toggleWrap = () => {
    setWrap(prev => {
      const next = !prev;
      try {
        localStorage.setItem(WRAP_STORAGE_KEY, next ? '1' : '0');
      } catch {
        /* ignore unavailable storage */
      }
      return next;
    });
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(content);
    } catch {
      try {
        const textarea = document.createElement('textarea');
        textarea.value = content;
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand('copy');
        textarea.remove();
      } catch {
        return;
      }
    }
    setCopied(true);
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className={`code-block${className ? ` ${className}` : ''}`}>
      <div className="code-block-head">
        <span className="code-block-lang">{language || t('chat.codeBlock')}</span>
        <div className="code-block-actions">
          <button
            type="button"
            className={`code-block-btn${wrap ? ' is-active' : ''}`}
            aria-pressed={wrap}
            title={wrap ? t('chat.codeWrapOff') : t('chat.codeWrapOn')}
            onClick={toggleWrap}
          >
            <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M2.5 4h11M2.5 8h11M2.5 12h7.5M12.5 10.5 14 12l-1.5 1.5" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            <span>{t('chat.codeWrap')}</span>
          </button>
          <button
            type="button"
            className={`code-block-btn${copied ? ' is-active' : ''}`}
            title={copied ? t('chat.copied') : t('chat.copyCode')}
            onClick={() => void copy()}
          >
            {copied ? (
              <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path d="m3.5 8.3 3 3 6-6.2" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            ) : (
              <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <rect x="5.4" y="5.4" width="7.8" height="7.8" rx="1.6" stroke="currentColor" strokeWidth="1.3" />
                <path d="M10.4 5.4V4.2a1.4 1.4 0 0 0-1.4-1.4H4.2a1.4 1.4 0 0 0-1.4 1.4V9a1.4 1.4 0 0 0 1.4 1.4h1.2" stroke="currentColor" strokeWidth="1.3" />
              </svg>
            )}
            <span>{copied ? t('chat.copied') : t('chat.copyCode')}</span>
          </button>
        </div>
      </div>
      <pre className={`code-block-pre${wrap ? ' is-wrap' : ''}`}>
        <code>{content}</code>
      </pre>
    </div>
  );
}

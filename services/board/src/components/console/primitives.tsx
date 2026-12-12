"use client";

/* Console primitives (F-136).
 *
 * The board service ships no Tailwind/shadcn, so the ported console renders
 * through this small set of local primitives styled by `console.css`. Native
 * `<dialog>` keeps the dialogs focus-trapped and Escape-dismissable without a
 * portal dependency.
 */

import {
  useEffect,
  useId,
  useRef,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
} from "react";

export type BadgeVariant = "default" | "secondary" | "outline" | "destructive";

export function Badge({
  variant = "secondary",
  className,
  children,
}: {
  variant?: BadgeVariant;
  className?: string;
  children: ReactNode;
}) {
  return <span className={`c-badge c-badge--${variant}${className ? ` ${className}` : ""}`}>{children}</span>;
}

export type ButtonVariant = "default" | "outline" | "ghost" | "destructive";
export type ButtonSize = "default" | "sm" | "icon";

export function Button({
  variant = "default",
  size = "default",
  className,
  type = "button",
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
}) {
  const classes = [
    "c-btn",
    variant !== "default" ? `c-btn--${variant}` : "",
    size !== "default" ? `c-btn--${size}` : "",
    className ?? "",
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <button type={type} className={classes} {...rest}>
      {children}
    </button>
  );
}

export function Card({ className, style, children }: { className?: string; style?: CSSProperties; children: ReactNode }) {
  return <div className={`c-card${className ? ` ${className}` : ""}`} style={style}>{children}</div>;
}

export function CardHeader({ className, style, children }: { className?: string; style?: CSSProperties; children: ReactNode }) {
  return <div className={`c-card-head${className ? ` ${className}` : ""}`} style={style}>{children}</div>;
}

export function CardTitle({ className, style, children }: { className?: string; style?: CSSProperties; children: ReactNode }) {
  return <h3 className={`c-card-title${className ? ` ${className}` : ""}`} style={style}>{children}</h3>;
}

export function CardContent({ className, style, children }: { className?: string; style?: CSSProperties; children: ReactNode }) {
  return <div className={`c-card-body${className ? ` ${className}` : ""}`} style={style}>{children}</div>;
}

export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden="true" className={`c-skeleton${className ? ` ${className}` : ""}`} />;
}

export function Input(props: InputHTMLAttributes<HTMLInputElement>) {
  const { className, ...rest } = props;
  return <input className={`c-input${className ? ` ${className}` : ""}`} {...rest} />;
}

export function Select(props: SelectHTMLAttributes<HTMLSelectElement>) {
  const { className, children, ...rest } = props;
  return (
    <select className={`c-select${className ? ` ${className}` : ""}`} {...rest}>
      {children}
    </select>
  );
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="c-field">
      <span>{label}</span>
      {children}
    </label>
  );
}

/** Native modal dialog. `open` drives showModal()/close() so the browser owns
 *  the focus trap, Escape key and backdrop. */
export function Dialog({
  open,
  onOpenChange,
  children,
  labelledBy,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
  labelledBy?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) el.showModal();
    if (!open && el.open) el.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      className="c-dialog"
      aria-labelledby={labelledBy}
      onClose={() => {
        if (open) onOpenChange(false);
      }}
    >
      {open ? <div className="c-dialog-body">{children}</div> : null}
    </dialog>
  );
}

/** Accessible inline-end slide-over drawer backed by native `<dialog>`.
 *  Browser owns focus trapping and Escape dismissal; backdrop clicks dismiss. */
export function Drawer({
  open,
  onOpenChange,
  title,
  subtitle,
  headerBadge,
  labelledBy,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  subtitle?: ReactNode;
  headerBadge?: ReactNode;
  labelledBy?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const autoId = useId();
  const titleId = labelledBy ?? autoId;

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) el.showModal();
    if (!open && el.open) el.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      className="c-drawer"
      aria-labelledby={titleId}
      onClick={(event) => {
        if (event.target === ref.current) onOpenChange(false);
      }}
      onClose={() => {
        if (open) onOpenChange(false);
      }}
    >
      {open ? (
        <div className="c-drawer-panel">
          <header className="c-drawer-head">
            <div className="c-drawer-head-main">
              <div className="c-row" style={{ gap: 8 }}>
                <h2 id={titleId} className="c-drawer-title">
                  {title}
                </h2>
                {headerBadge}
              </div>
              {subtitle ? <p className="c-drawer-subtitle">{subtitle}</p> : null}
            </div>
            <Button
              variant="ghost"
              size="icon"
              aria-label="Close"
              onClick={() => onOpenChange(false)}
              className="c-drawer-close"
            >
              <Icon name="x" />
            </Button>
          </header>
          <div className="c-drawer-body">{children}</div>
        </div>
      ) : null}
    </dialog>
  );
}

const ICON_PATHS: Record<string, string> = {
  plus: "M12 5v14M5 12h14",
  "arrow-right": "M5 12h14M13 6l6 6-6 6",
  "arrow-up-right": "M7 17 17 7M7 7h10v10",
  "chevron-right": "M9 18l6-6-6-6",
  "chevron-left": "M15 18l-6-6 6-6",
  check: "M20 6 9 17l-5-5",
  database: "M12 3c4.4 0 8 1.3 8 3s-3.6 3-8 3-8-1.3-8-3 3.6-3 8-3Zm8 6c0 1.7-3.6 3-8 3s-8-1.3-8-3m16 6c0 1.7-3.6 3-8 3s-8-1.3-8-3M4 6v12m16-12v12",
  history: "M3 12a9 9 0 1 0 3-6.7M3 4v5h5M12 7v5l3 2",
  list: "M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01",
  more: "M5 12h.01M12 12h.01M19 12h.01",
  snowflake: "M12 2v20M4.2 6.5l15.6 11M19.8 6.5l-15.6 11M12 7l3-3M12 7 9 4m3 16 3-3m-3 3-3-3M6.5 4.2l1.2 3.4M6.5 19.8l1.2-3.4m9.8 3.4-1.2-3.4m1.2-11.2-1.2 3.4",
  search: "M21 21l-4.3-4.3M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Z",
  filter: "M3 4h18l-7 8v6l-4 2v-8L3 4Z",
  x: "M18 6 6 18M6 6l12 12",
  refresh: "M21 12a9 9 0 0 1-15.5 6.2M3 12a9 9 0 0 1 15.5-6.2M3 19v-5h5m13-3v5h-5",
  alert: "M12 9v4m0 4h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z",
  play: "M6 3l14 9-14 9V3Z",
  pause: "M8 4v16M16 4v16",
  shield: "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z",
  wrench: "M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.4 2.4-2.6-2.6 2.4-2.8Z",
  activity: "M22 12h-4l-3 9L9 3l-3 9H2",
  clock: "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Zm0-15v5l3 3",
  factory: "M2 20h20M4 20V8l6 4V8l6 4V4h4v16",
  "check-circle": "M22 11.1V12a10 10 0 1 1-5.9-9.1M22 4 12 14l-3-3",
  server: "M4 4h16v6H4V4Zm0 10h16v6H4v-6ZM8 7h.01M8 17h.01",
  globe: "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20ZM2 12h20M12 2a15 15 0 0 1 0 20 15 15 0 0 1 0-20Z",
  smartphone: "M7 2h10a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2Zm3 16h4",
  flask: "M9 3h6M10 3v6L5 19a2 2 0 0 0 1.7 3h10.6a2 2 0 0 0 1.7-3L14 9V3M7.5 14h9",
  route: "M6 19a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm12-8a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM9 16h6a4 4 0 0 0 0-8h-1",
  "external-link": "M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6",
  terminal: "M4 17l6-6-6-6M12 19h8",
  "file-text": "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Zm0 0v6h6M16 13H8M16 17H8M10 9H8",
  lock: "M5 11h14v10H5V11Zm2 0V7a5 5 0 0 1 10 0v4",
  cpu: "M9 9h6v6H9V9Zm-5 1h2M4 14h2M18 10h2M18 14h2M10 4v2M14 4v2M10 18v2M14 18v2M7 6h10a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1Z",
  layers: "M12 2 2 7l10 5 10-5-10-5ZM2 17l10 5 10-5M2 12l10 5 10-5",
  "git-branch": "M6 3v12M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm12-12a9 9 0 0 1-9 9",
  spinner: "M21 12a9 9 0 1 1-6.2-8.6",
};

export function Icon({ name, className, label }: { name: keyof typeof ICON_PATHS | string; className?: string; label?: string }) {
  const path = ICON_PATHS[name] ?? ICON_PATHS.activity;
  return (
    <svg
      viewBox="0 0 24 24"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`c-icon${className ? ` ${className}` : ""}`}
      aria-hidden={label ? undefined : true}
      role={label ? "img" : undefined}
      aria-label={label}
    >
      <path d={path} />
    </svg>
  );
}

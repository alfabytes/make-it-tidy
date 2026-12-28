import { AlertCircle, Loader2, RefreshCw, Smartphone, Usb } from "lucide-react";

export interface ConnectionScreenProps {
  polling: boolean;
  error: string | null;
  bridgeError: string | null;
  lastCheckedAt: Date | null;
  onRetry: () => void;
}

export function ConnectionScreen({
  polling,
  error,
  bridgeError,
  lastCheckedAt,
  onRetry,
}: ConnectionScreenProps) {
  if (bridgeError) {
    return (
      <div
        className="flex h-full w-full items-center justify-center bg-[#0c0d10] p-6 text-neutral-100"
        style={{
          backgroundImage:
            "radial-gradient(circle at 22% 18%, rgba(244,63,94,0.10) 0%, transparent 45%), radial-gradient(circle at 80% 78%, rgba(56,189,248,0.06) 0%, transparent 48%)",
        }}
      >
        <div className="w-full max-w-md rounded-3xl border border-rose-500/30 bg-neutral-950/85 p-7 shadow-2xl backdrop-blur-2xl">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-rose-500/30 bg-rose-500/15 text-rose-300">
            <AlertCircle className="h-6 w-6" />
          </div>
          <h1 className="mt-4 text-lg font-semibold tracking-tight text-white">
            Could not start local bridge
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-neutral-300">
            Make It Tidy needs its local Python bridge to communicate with your iPhone over USB.
          </p>
          <div className="mt-4 rounded-xl border border-rose-500/20 bg-rose-950/40 px-3.5 py-2.5 font-mono text-[11px] leading-relaxed text-rose-200 break-words">
            {bridgeError}
          </div>
          <div className="mt-5 flex items-center gap-3">
            <button
              type="button"
              onClick={onRetry}
              className="inline-flex items-center gap-2 rounded-xl border border-white/15 bg-white/10 px-4 py-2 text-sm font-medium text-white transition hover:bg-white/15"
            >
              <RefreshCw className="h-4 w-4" />
              Retry
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      className="flex h-full w-full items-center justify-center bg-[#0c0d10] p-6 text-neutral-100"
      style={{
        backgroundImage:
          "radial-gradient(circle at 20% 15%, rgba(56,189,248,0.10) 0%, transparent 45%), radial-gradient(circle at 80% 30%, rgba(168,85,247,0.08) 0%, transparent 46%), radial-gradient(circle at 50% 90%, rgba(16,185,129,0.07) 0%, transparent 48%)",
      }}
    >
      <div className="w-full max-w-md rounded-3xl border border-white/10 bg-neutral-950/80 p-8 text-center shadow-2xl backdrop-blur-2xl">
        <div className="relative mx-auto flex h-16 w-16 items-center justify-center rounded-2xl border border-sky-400/25 bg-sky-500/10 text-sky-300 shadow-[0_0_40px_rgba(56,189,248,0.18)]">
          <Smartphone className="h-8 w-8" />
          <span
            aria-hidden="true"
            className="absolute -bottom-1.5 -right-1.5 flex h-6 w-6 items-center justify-center rounded-full border border-white/15 bg-neutral-900 text-neutral-300"
          >
            <Usb className="h-3.5 w-3.5" />
          </span>
        </div>

        <h1 className="mt-5 text-xl font-semibold tracking-tight text-white">
          Connect your iPhone
        </h1>
        <p className="mt-2.5 text-sm leading-relaxed text-neutral-300">
          Plug in your iPhone via USB, unlock it, and tap{" "}
          <span className="font-medium text-white">Trust This Computer</span>.
        </p>

        {error && (
          <div
            role="alert"
            className="mt-4 flex items-start gap-2 rounded-xl border border-amber-400/30 bg-amber-500/10 px-3.5 py-2.5 text-left text-xs leading-relaxed text-amber-200"
          >
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-300" />
            <span>{error}</span>
          </div>
        )}

        <div className="mt-6 flex items-center justify-center gap-3">
          <button
            type="button"
            onClick={onRetry}
            disabled={polling}
            className="inline-flex items-center gap-2 rounded-xl border border-sky-400/40 bg-sky-500/20 px-4 py-2 text-sm font-medium text-sky-100 transition hover:bg-sky-500/30 disabled:cursor-wait disabled:opacity-60"
          >
            {polling ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <RefreshCw className="h-4 w-4" />
            )}
            Retry
          </button>
        </div>

        <div className="mt-5 flex items-center justify-center gap-2 text-[11px] text-neutral-500">
          <span
            aria-hidden="true"
            className={[
              "h-1.5 w-1.5 rounded-full",
              polling ? "animate-pulse bg-sky-400" : "bg-neutral-500",
            ].join(" ")}
          />
          <span>
            {polling
              ? "Scanning for iPhone…"
              : lastCheckedAt
                ? `Auto-checking every 2s · last checked ${lastCheckedAt.toLocaleTimeString([], {
                    hour: "2-digit",
                    minute: "2-digit",
                    second: "2-digit",
                  })}`
                : "Auto-checking every 2s…"}
          </span>
        </div>
      </div>
    </div>
  );
}

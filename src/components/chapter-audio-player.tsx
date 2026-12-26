import { useEffect, useRef, useState } from "react";
import { Loader2, Pause, Play } from "lucide-react";

const PLAYBACK_RATES = [0.5, 0.75, 1, 1.25, 1.5, 2] as const;
const RATE_STORAGE_KEY = "wd-chapter-audio-rate";
const CONTINUE_STORAGE_KEY = "wd-audio-continue";

function formatTime(seconds: number) {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const total = Math.floor(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

function readStoredRate() {
  const raw = localStorage.getItem(RATE_STORAGE_KEY);
  const value = raw ? Number(raw) : 1;
  return PLAYBACK_RATES.includes(value as (typeof PLAYBACK_RATES)[number])
    ? value
    : 1;
}

export function ChapterAudioPlayer({
  src,
  nextUrl,
}: {
  src: string;
  nextUrl: string | null;
}) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [rate, setRate] = useState(1);
  const [shouldAutoplay, setShouldAutoplay] = useState(false);
  const [speedOpen, setSpeedOpen] = useState(false);
  // Create <audio> after mount so ClientRouter swaps don't leave it inert.
  const [audioMounted, setAudioMounted] = useState(false);

  const progress = duration > 0 ? Math.min(currentTime / duration, 1) : 0;

  useEffect(() => {
    setAudioMounted(true);
    const storedRate = readStoredRate();
    setRate(storedRate);
    const continueListening = sessionStorage.getItem(CONTINUE_STORAGE_KEY) === "1";
    setShouldAutoplay(continueListening);
  }, []);

  useEffect(() => {
    const stopForNavigation = () => {
      audioRef.current?.pause();
    };
    document.addEventListener("astro:before-preparation", stopForNavigation);
    return () => {
      document.removeEventListener("astro:before-preparation", stopForNavigation);
      audioRef.current?.pause();
    };
  }, []);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.playbackRate = rate;
  }, [rate, audioMounted]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !shouldAutoplay || !audioMounted) return;

    const tryPlay = async () => {
      setIsLoading(true);
      try {
        await audio.play();
        setIsPlaying(true);
      } catch {
        setIsPlaying(false);
      } finally {
        setIsLoading(false);
      }
    };

    void tryPlay();
  }, [shouldAutoplay, src, audioMounted]);

  useEffect(() => {
    if (!speedOpen) return;

    const close = () => setSpeedOpen(false);
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, [speedOpen]);

  const togglePlay = async () => {
    const audio = audioRef.current;
    if (!audio) return;

    if (audio.paused) {
      setIsLoading(true);
      try {
        await audio.play();
        setIsPlaying(true);
        sessionStorage.setItem(CONTINUE_STORAGE_KEY, "1");
      } catch {
        setIsPlaying(false);
      } finally {
        setIsLoading(false);
      }
    } else {
      audio.pause();
      setIsPlaying(false);
      sessionStorage.removeItem(CONTINUE_STORAGE_KEY);
    }
  };

  const handleRateChange = (nextRate: number) => {
    setRate(nextRate);
    localStorage.setItem(RATE_STORAGE_KEY, String(nextRate));
    setSpeedOpen(false);
  };

  const handleSeek = (value: string) => {
    const audio = audioRef.current;
    if (!audio) return;
    const nextTime = Number(value);
    audio.currentTime = nextTime;
    setCurrentTime(nextTime);
  };

  const handleEnded = () => {
    setIsPlaying(false);
    if (!nextUrl) {
      sessionStorage.removeItem(CONTINUE_STORAGE_KEY);
      return;
    }

    sessionStorage.setItem(CONTINUE_STORAGE_KEY, "1");
    window.location.href = nextUrl;
  };

  return (
    <div className="mt-7 mb-6">
      <style>{`
        .wd-audio-range {
          -webkit-appearance: none;
          appearance: none;
          width: 100%;
          height: 18px;
          margin: 0;
          background: transparent;
          cursor: pointer;
        }
        .wd-audio-range:focus-visible {
          outline: none;
        }
        .wd-audio-range::-webkit-slider-runnable-track {
          height: 3px;
          border-radius: 999px;
          background: linear-gradient(
            to right,
            var(--primary) 0%,
            var(--primary) var(--wd-audio-progress),
            color-mix(in oklch, var(--foreground) 12%, transparent) var(--wd-audio-progress),
            color-mix(in oklch, var(--foreground) 12%, transparent) 100%
          );
        }
        .wd-audio-range::-webkit-slider-thumb {
          -webkit-appearance: none;
          appearance: none;
          width: 12px;
          height: 12px;
          margin-top: -4.5px;
          border-radius: 999px;
          background: var(--primary);
          border: 2px solid var(--background);
          box-shadow: 0 0 0 1px color-mix(in oklch, var(--primary) 35%, transparent);
        }
        .wd-audio-range::-moz-range-track {
          height: 3px;
          border-radius: 999px;
          background: color-mix(in oklch, var(--foreground) 12%, transparent);
        }
        .wd-audio-range::-moz-range-progress {
          height: 3px;
          border-radius: 999px;
          background: var(--primary);
        }
        .wd-audio-range::-moz-range-thumb {
          width: 12px;
          height: 12px;
          border-radius: 999px;
          background: var(--primary);
          border: 2px solid var(--background);
        }
      `}</style>
      {audioMounted && (
        <audio
          ref={audioRef}
          src={src}
          preload={shouldAutoplay ? "auto" : "none"}
          onWaiting={() => setIsLoading(true)}
          onPlaying={() => {
            setIsPlaying(true);
            setIsLoading(false);
          }}
          onCanPlay={() => setIsLoading(false)}
          onPlay={() => {
            setIsPlaying(true);
            sessionStorage.setItem(CONTINUE_STORAGE_KEY, "1");
          }}
          onPause={() => {
            setIsPlaying(false);
            setIsLoading(false);
          }}
          onTimeUpdate={(event) => setCurrentTime(event.currentTarget.currentTime)}
          onLoadedMetadata={(event) => setDuration(event.currentTarget.duration)}
          onEnded={() => {
            setIsLoading(false);
            handleEnded();
          }}
          onError={() => {
            setIsLoading(false);
            setIsPlaying(false);
          }}
        />
      )}
      <div className="rounded-[1.35rem] border border-border/55 bg-[color-mix(in_oklch,var(--card)_88%,var(--muted))] px-3 py-3 shadow-[0_10px_30px_-24px_rgba(40,28,18,0.45)] sm:px-4">
        <div className="mb-2 flex items-center justify-between gap-3 px-1">
          <p className="font-serif text-[13px] tracking-[0.14em] text-muted-foreground uppercase">
            Listen
          </p>
          <div className="flex items-center gap-3">
            <p className="font-mono text-[11px] tabular-nums text-muted-foreground/80">
              {formatTime(currentTime)}
              <span className="mx-1.5 text-border">/</span>
              {formatTime(duration)}
            </p>
            <div className="relative shrink-0">
              <button
                type="button"
                className="inline-flex h-8 min-w-12 items-center justify-center rounded-full border border-border/70 bg-background/80 px-2.5 font-mono text-xs tabular-nums text-foreground transition hover:bg-muted"
                onClick={(event) => {
                  event.stopPropagation();
                  setSpeedOpen((open) => !open);
                }}
                aria-label="Playback speed"
                aria-expanded={speedOpen}
              >
                {rate}×
              </button>
              {speedOpen && (
                <div
                  className="absolute right-0 bottom-full z-20 mb-2 grid w-40 grid-cols-3 gap-1 rounded-2xl border border-border/70 bg-popover p-1.5 shadow-lg"
                  onClick={(event) => event.stopPropagation()}
                >
                  {PLAYBACK_RATES.map((item) => (
                    <button
                      key={item}
                      type="button"
                      className={`rounded-xl px-2 py-1.5 font-mono text-xs tabular-nums transition ${
                        item === rate
                          ? "bg-primary text-primary-foreground"
                          : "text-foreground hover:bg-muted"
                      }`}
                      onClick={() => handleRateChange(item)}
                    >
                      {item}×
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-3">
          <button
            type="button"
            className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-[0_8px_18px_-10px_color-mix(in_oklch,var(--primary)_80%,black)] transition hover:brightness-105 disabled:cursor-wait"
            disabled={isLoading && !isPlaying}
            onClick={() => void togglePlay()}
            aria-label={
              isLoading
                ? "Loading audio"
                : isPlaying
                  ? "Pause audio"
                  : "Play audio"
            }
            aria-busy={isLoading}
          >
            {isLoading ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : isPlaying ? (
              <Pause className="h-4 w-4" />
            ) : (
              <Play className="ml-0.5 h-4 w-4" />
            )}
          </button>
          <div className="min-w-0 flex-1">
            <input
              type="range"
              min={0}
              max={duration || 0}
              step={0.1}
              value={Math.min(currentTime, duration || 0)}
              onChange={(event) => handleSeek(event.target.value)}
              className="wd-audio-range"
              style={{ ["--wd-audio-progress" as string]: `${progress * 100}%` }}
              aria-label="Audio progress"
            />
          </div>
        </div>
      </div>
    </div>
  );
}

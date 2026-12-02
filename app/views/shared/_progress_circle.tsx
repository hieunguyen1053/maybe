export function ProgressCircle({ progress }: { progress: number }) {
  const circumference = Math.PI * 14
  const offset = (100 - Math.max(0, Math.min(100, progress))) * circumference / 100
  return <svg width="16" height="16" aria-hidden="true" class="shrink-0">
    <circle class="fill-transparent stroke-current text-gray-300" r="7" cx="8" cy="8" stroke-width="2" />
    <circle class="fill-transparent" style="stroke:var(--color-blue-500)" r="7" cx="8" cy="8" stroke-width="2"
      stroke-dasharray={circumference} stroke-dashoffset={offset} transform="rotate(-90, 8, 8)" />
  </svg>
}

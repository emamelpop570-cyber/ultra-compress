export default function ProgressBar({
  value, indeterminate
}: { value: number; indeterminate?: boolean }) {
  return (
    <div className="w-full h-2 bg-bg-300 rounded-full overflow-hidden">
      <div
        className={`h-full bg-gradient-to-r from-accent to-accent-light transition-all
                    ${indeterminate ? 'animate-pulse w-1/3' : ''}`}
        style={indeterminate ? {} : { width: `${Math.min(100, Math.max(0, value))}%` }}
      />
    </div>
  );
}

interface BkashMarkProps {
  className?: string;
  size?: 'sm' | 'md' | 'lg';
}

export function BkashMark({ className = '', size = 'md' }: BkashMarkProps) {
  const dims = size === 'sm' ? 'w-6 h-6' : size === 'lg' ? 'w-10 h-10' : 'w-8 h-8';
  return (
    <span
      className={`inline-flex items-center justify-center rounded-lg bg-[#E2136E] text-white shrink-0 ${dims} ${className}`}
      aria-hidden="true"
    >
      <svg viewBox="0 0 36 36" fill="none" className="w-[70%] h-[70%]">
        <path d="M18 4L28.5 16.5L17.5 18.5L18 4Z" fill="white" fillOpacity="0.95" />
        <path d="M7.5 10L18 4L17.5 18.5L11 19L7.5 10Z" fill="white" fillOpacity="0.72" />
        <path d="M17.5 18.5L28.5 16.5L23.5 29L17.5 18.5Z" fill="white" fillOpacity="0.85" />
        <path d="M11 19L17.5 18.5L23.5 29L12.5 31L11 19Z" fill="white" fillOpacity="0.6" />
        <path d="M28.5 16.5L32 14.5L29 20.5L28.5 16.5Z" fill="white" fillOpacity="0.95" />
      </svg>
    </span>
  );
}

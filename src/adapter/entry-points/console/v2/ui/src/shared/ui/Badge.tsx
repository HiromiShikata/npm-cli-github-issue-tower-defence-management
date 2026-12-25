import type { HTMLAttributes } from 'react';

export const Badge = ({
  className = '',
  ...props
}: HTMLAttributes<HTMLSpanElement>) => (
  <span
    className={`inline-flex min-w-[20px] items-center justify-center rounded-full bg-[#484f58] px-[7px] py-px text-[0.6875rem] font-bold leading-[1.5] text-[#e6edf3] ${className}`}
    {...props}
  />
);

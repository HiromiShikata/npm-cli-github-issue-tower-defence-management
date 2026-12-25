import type { ButtonHTMLAttributes } from 'react';

export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'default' | 'ghost';
};

export const Button = ({
  className = '',
  variant = 'default',
  ...props
}: ButtonProps) => (
  <button
    className={`inline-flex items-center justify-center rounded px-3 py-2 text-sm font-medium transition-colors ${
      variant === 'ghost'
        ? 'text-[#8b949e] hover:bg-[#21262d] hover:text-[#e6edf3]'
        : 'bg-[#2f81f7] text-white hover:bg-[#388bfd]'
    } ${className}`}
    {...props}
  />
);

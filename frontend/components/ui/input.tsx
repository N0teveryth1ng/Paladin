import * as React from 'react';

import { cn } from '../../lib/utils';

export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(
  ({ className, type, ...props }, ref) => (
    <input
      ref={ref}
      type={type}
      className={cn(
        'h-7 w-full rounded-md border border-line bg-transparent px-2 text-[12px] text-fg outline-none transition-colors duration-100 placeholder:text-fg-faint focus-visible:border-line-strong focus-visible:ring-1 focus-visible:ring-accent/40 disabled:opacity-40',
        className,
      )}
      {...props}
    />
  ),
);
Input.displayName = 'Input';

export const Textarea = React.forwardRef<
  HTMLTextAreaElement,
  React.TextareaHTMLAttributes<HTMLTextAreaElement>
>(({ className, ...props }, ref) => (
  <textarea
    ref={ref}
    className={cn(
      'w-full resize-none rounded-md border border-line bg-transparent px-2 py-1.5 text-[12px] leading-5 text-fg outline-none transition-colors duration-100 placeholder:text-fg-faint focus-visible:border-line-strong focus-visible:ring-1 focus-visible:ring-accent/40 disabled:opacity-40',
      className,
    )}
    {...props}
  />
));
Textarea.displayName = 'Textarea';

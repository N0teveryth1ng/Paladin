'use client';

import { ArrowUp } from 'lucide-react';
import { useEffect, useRef, type FormEvent } from 'react';

import { Button } from '../../components/ui/button';
import { Textarea } from '../../components/ui/input';

const MAX_TEXTAREA_HEIGHT = 24 * 6 + 16; // ~6 rows

export function PromptBox({
  disabled,
  value,
  onChange,
  onSubmit,
}: {
  disabled: boolean;
  value: string;
  onChange: (value: string) => void;
  onSubmit: (prompt: string) => void;
}) {
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const trimmed = value.trim();
  const canSubmit = !disabled && trimmed.length > 0;

  const resize = () => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, MAX_TEXTAREA_HEIGHT)}px`;
  };

  useEffect(() => {
    resize();
  }, [value]);

  const submitPrompt = (): void => {
    if (!canSubmit) return;
    onSubmit(trimmed);
    onChange('');
    if (inputRef.current) inputRef.current.style.height = '';
  };

  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    submitPrompt();
  };

  return (
    <form
      className="mx-3 my-3 shrink-0"
      data-testid="prompt-box"
      onSubmit={submit}
    >
      <div className="relative rounded-lg border border-gray-200 bg-white shadow-sm transition-colors duration-100 focus-within:border-gray-300 dark:border-white/10 dark:bg-[#252525] dark:focus-within:border-white/20">
        <Textarea
          ref={inputRef}
          id="run-prompt"
          className="min-h-[44px] max-h-[160px] w-full resize-none border-0 bg-transparent px-3 py-2.5 pr-12 text-[14px] leading-6 shadow-none placeholder:text-gray-400 focus-visible:border-0 focus-visible:ring-0 dark:placeholder:text-zinc-500"
          data-testid="prompt-input"
          value={value}
          placeholder="Describe a system to design..."
          disabled={disabled}
          onChange={(event) => onChange(event.target.value)}
          rows={1}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              submitPrompt();
            }
          }}
        />
        <Button
          className="absolute bottom-1.5 right-1.5 h-8 w-8 rounded-md bg-gray-900 text-white shadow-sm hover:bg-gray-800 dark:bg-white dark:text-gray-900 dark:hover:bg-gray-100"
          type="submit"
          size="icon"
          variant="default"
          data-testid="generate-button"
          aria-label="Generate"
          title="Generate"
          disabled={!canSubmit}
        >
          <ArrowUp className="h-4 w-4" aria-hidden="true" />
        </Button>
      </div>
    </form>
  );
}

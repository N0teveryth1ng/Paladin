'use client';

import { ArrowUp } from 'lucide-react';
import { useRef, useState, type FormEvent } from 'react';

import { Button } from '../../components/ui/button';
import { Textarea } from '../../components/ui/input';

/**
 * Premium composer for turning a plain-language idea into a first draft.
 */
export function PromptBox({
  disabled,
  onSubmit,
}: {
  disabled: boolean;
  onSubmit: (prompt: string) => void;
}) {
  const [value, setValue] = useState('');
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const trimmed = value.trim();
  const canSubmit = !disabled && trimmed.length > 0;

  const submitPrompt = (): void => {
    if (!canSubmit) return;
    onSubmit(trimmed);
    setValue('');
    if (inputRef.current) inputRef.current.style.height = '';
  };

  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    submitPrompt();
  };

  return (
    <form
      className="mx-3 mb-3 mt-auto flex items-end gap-2 rounded-lg border border-gray-200 bg-white p-2 shadow-sm transition-colors duration-100 focus-within:border-gray-300 dark:border-white/10 dark:bg-[#252525] dark:focus-within:border-white/20"
      data-testid="prompt-box"
      onSubmit={submit}
    >
      <Textarea
        ref={inputRef}
        id="run-prompt"
        className="min-h-7 max-h-28 flex-1 border-0 bg-transparent px-1.5 py-1 text-[13px] leading-5 shadow-none focus-visible:border-0 focus-visible:ring-0"
        data-testid="prompt-input"
        value={value}
        placeholder="Describe a system to design…"
        disabled={disabled}
        onChange={(event) => {
          setValue(event.target.value);
          event.currentTarget.style.height = 'auto';
          event.currentTarget.style.height = `${Math.min(event.currentTarget.scrollHeight, 110)}px`;
        }}
        rows={1}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault();
            submitPrompt();
          }
        }}
      />
      <div className="flex shrink-0">
        <Button
          className="h-8 w-8 rounded-md bg-gray-900 text-white shadow-sm hover:bg-gray-800 dark:bg-white dark:text-gray-900 dark:hover:bg-gray-100"
          type="submit"
          size="icon"
          variant="default"
          data-testid="generate-button"
          aria-label="Draw architecture"
          title="Draw architecture"
          disabled={!canSubmit}
        >
          <ArrowUp className="h-4 w-4" aria-hidden="true" />
        </Button>
      </div>
    </form>
  );
}

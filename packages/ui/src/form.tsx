"use client";

import * as CheckboxPrimitive from "@radix-ui/react-checkbox";
import * as SelectPrimitive from "@radix-ui/react-select";
import * as SliderPrimitive from "@radix-ui/react-slider";
import * as SwitchPrimitive from "@radix-ui/react-switch";
import * as ToggleGroup from "@radix-ui/react-toggle-group";
import { useId, type InputHTMLAttributes, type ReactNode, type Ref } from "react";
import { Icon } from "./icon";
import { cn } from "./utils";

/** Label, control, hint and error as one unit, so every field is named and described for assistive tech. */
export function Field({
  label,
  hint,
  error,
  children,
}: {
  label: string;
  hint?: string;
  error?: string;
  children: (ids: { id: string; describedBy: string | undefined; invalid: boolean }) => ReactNode;
}) {
  const id = useId();
  const describedBy = error ? `${id}-error` : hint ? `${id}-hint` : undefined;
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-meta text-text-2">
        {label}
      </label>
      {children({ id, describedBy, invalid: Boolean(error) })}
      {error ? (
        <p id={`${id}-error`} className="flex items-center gap-1 text-meta text-danger">
          <Icon name="CircleAlert" size={12} />
          {error}
        </p>
      ) : hint ? (
        <p id={`${id}-hint`} className="text-meta text-text-3">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  invalid?: boolean;
  mono?: boolean;
  ref?: Ref<HTMLInputElement>;
}

export function Input({ invalid, mono, className, ...rest }: InputProps) {
  return (
    <input
      aria-invalid={invalid || undefined}
      className={cn(
        "h-8 w-full rounded-control border bg-bg-2 px-2 text-ui text-text-1 placeholder:text-text-3 transition-colors duration-hover ease-instrument",
        "hover:border-text-3 disabled:cursor-not-allowed disabled:opacity-50",
        invalid ? "border-danger" : "border-line-2",
        mono && "font-mono",
        className,
      )}
      {...rest}
    />
  );
}

export function Checkbox({
  checked,
  onCheckedChange,
  disabled,
  label,
  id,
}: {
  checked: boolean | "indeterminate";
  onCheckedChange?: (checked: boolean | "indeterminate") => void;
  disabled?: boolean;
  label: string;
  id?: string;
}) {
  const auto = useId();
  const cid = id ?? auto;
  return (
    <div className="flex items-center gap-2">
      <CheckboxPrimitive.Root
        id={cid}
        checked={checked}
        onCheckedChange={onCheckedChange}
        disabled={disabled}
        className={cn(
          "flex size-4 shrink-0 items-center justify-center rounded-chip border transition-colors duration-hover ease-instrument",
          "border-line-2 bg-bg-2 hover:border-text-3 data-[state=checked]:border-accent data-[state=checked]:bg-accent data-[state=indeterminate]:border-accent data-[state=indeterminate]:bg-accent",
          "disabled:cursor-not-allowed disabled:opacity-50",
        )}
      >
        <CheckboxPrimitive.Indicator className="text-bg-0">
          {checked === "indeterminate" ? <Icon name="Minus" size={12} /> : <Icon name="Check" size={12} />}
        </CheckboxPrimitive.Indicator>
      </CheckboxPrimitive.Root>
      <label htmlFor={cid} className={cn("text-ui text-text-1", disabled && "opacity-50")}>
        {label}
      </label>
    </div>
  );
}

export function Switch({
  checked,
  onCheckedChange,
  disabled,
  label,
}: {
  checked: boolean;
  onCheckedChange?: (checked: boolean) => void;
  disabled?: boolean;
  label: string;
}) {
  const id = useId();
  return (
    <div className="flex items-center gap-2">
      <SwitchPrimitive.Root
        id={id}
        checked={checked}
        onCheckedChange={onCheckedChange}
        disabled={disabled}
        className={cn(
          "relative h-4 w-7 shrink-0 rounded-control border transition-colors duration-state ease-instrument",
          "border-line-2 bg-bg-2 hover:border-text-3 data-[state=checked]:border-accent data-[state=checked]:bg-accent-dim",
          "disabled:cursor-not-allowed disabled:opacity-50",
        )}
      >
        <SwitchPrimitive.Thumb className="block size-3 translate-x-px rounded-chip bg-text-2 transition-transform duration-state ease-instrument data-[state=checked]:translate-x-[13px] data-[state=checked]:bg-accent" />
      </SwitchPrimitive.Root>
      <label htmlFor={id} className={cn("text-ui text-text-1", disabled && "opacity-50")}>
        {label}
      </label>
    </div>
  );
}

export function Slider({
  value,
  onValueChange,
  min,
  max,
  step = 1,
  label,
  disabled,
}: {
  value: number;
  onValueChange?: (value: number) => void;
  min: number;
  max: number;
  step?: number;
  label: string;
  disabled?: boolean;
}) {
  return (
    <SliderPrimitive.Root
      value={[value]}
      onValueChange={(v) => onValueChange?.(v[0] ?? value)}
      min={min}
      max={max}
      step={step}
      disabled={disabled}
      className={cn("relative flex h-4 w-full touch-none items-center select-none", disabled && "opacity-50")}
    >
      <SliderPrimitive.Track className="relative h-1 grow rounded-chip bg-bg-3">
        <SliderPrimitive.Range className="absolute h-full rounded-chip bg-accent" />
      </SliderPrimitive.Track>
      <SliderPrimitive.Thumb
        aria-label={label}
        className="block size-4 rounded-chip border border-accent bg-bg-0 transition-colors duration-hover ease-instrument hover:bg-bg-3 active:bg-accent-dim"
      />
    </SliderPrimitive.Root>
  );
}

export function SegmentedControl<T extends string>({
  value,
  onValueChange,
  options,
  label,
}: {
  value: T;
  onValueChange: (value: T) => void;
  options: ReadonlyArray<{ value: T; label: string }>;
  label: string;
}) {
  return (
    <ToggleGroup.Root
      type="single"
      value={value}
      // Radix emits an empty string when the active item is pressed again. A segmented control always has a value.
      onValueChange={(v) => v && onValueChange(v as T)}
      aria-label={label}
      className="inline-flex rounded-control border border-line-2 bg-bg-2 p-px"
    >
      {options.map((o) => (
        <ToggleGroup.Item
          key={o.value}
          value={o.value}
          className="h-7 rounded-chip px-2 text-meta text-text-2 transition-colors duration-hover ease-instrument hover:text-text-1 data-[state=on]:bg-bg-3 data-[state=on]:text-text-1"
        >
          {o.label}
        </ToggleGroup.Item>
      ))}
    </ToggleGroup.Root>
  );
}

export function Select({
  value,
  onValueChange,
  options,
  placeholder,
  disabled,
  invalid,
  id,
  describedBy,
  label,
}: {
  value: string | undefined;
  onValueChange?: (value: string) => void;
  options: ReadonlyArray<{ value: string; label: string }>;
  placeholder?: string;
  disabled?: boolean;
  invalid?: boolean;
  id?: string;
  describedBy?: string | undefined;
  /** Accessible name, for a select with no visible label. */
  label?: string;
}) {
  return (
    <SelectPrimitive.Root value={value} onValueChange={onValueChange} disabled={disabled}>
      <SelectPrimitive.Trigger
        id={id}
        aria-label={label}
        aria-describedby={describedBy}
        aria-invalid={invalid || undefined}
        className={cn(
          "flex h-8 w-full items-center justify-between gap-2 rounded-control border bg-bg-2 px-2 text-ui text-text-1 transition-colors duration-hover ease-instrument",
          "hover:border-text-3 disabled:cursor-not-allowed disabled:opacity-50",
          invalid ? "border-danger" : "border-line-2",
        )}
      >
        <SelectPrimitive.Value placeholder={<span className="text-text-3">{placeholder}</span>} />
        <SelectPrimitive.Icon className="text-text-2">
          <Icon name="ChevronDown" size={14} />
        </SelectPrimitive.Icon>
      </SelectPrimitive.Trigger>
      <SelectPrimitive.Portal>
        <SelectPrimitive.Content
          position="popper"
          sideOffset={4}
          className="z-50 min-w-(--radix-select-trigger-width) rounded-panel border border-line-2 bg-bg-2 p-1 shadow-floating"
        >
          <SelectPrimitive.Viewport>
            {options.map((o) => (
              <SelectPrimitive.Item
                key={o.value}
                value={o.value}
                className="flex h-7 cursor-default items-center justify-between gap-2 rounded-control px-2 text-ui text-text-1 outline-none data-highlighted:bg-bg-3 data-disabled:opacity-50"
              >
                <SelectPrimitive.ItemText>{o.label}</SelectPrimitive.ItemText>
                <SelectPrimitive.ItemIndicator className="text-accent">
                  <Icon name="Check" size={12} />
                </SelectPrimitive.ItemIndicator>
              </SelectPrimitive.Item>
            ))}
          </SelectPrimitive.Viewport>
        </SelectPrimitive.Content>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  );
}

"use client";

import { Slot } from "@radix-ui/react-slot";
import type { ButtonHTMLAttributes, ReactNode, Ref } from "react";
import { Icon, type IconName } from "./icon";
import { cn } from "./utils";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
export type ButtonSize = "sm" | "md";

const base =
  "inline-flex shrink-0 items-center justify-center gap-2 rounded-control border font-medium whitespace-nowrap select-none " +
  "transition-colors duration-hover ease-instrument disabled:cursor-not-allowed disabled:opacity-50 aria-busy:cursor-progress";

const variants: Record<ButtonVariant, string> = {
  primary:
    "border-accent bg-accent text-bg-0 hover:bg-text-1 hover:border-text-1 active:bg-text-2 active:border-text-2",
  secondary:
    "border-line-2 bg-bg-2 text-text-1 hover:bg-bg-3 hover:border-text-3 active:bg-bg-1",
  ghost: "border-transparent bg-transparent text-text-2 hover:bg-bg-3 hover:text-text-1 active:bg-bg-2",
  danger:
    "border-danger bg-transparent text-danger hover:bg-danger hover:text-bg-0 active:bg-danger active:text-bg-0",
};

const sizes: Record<ButtonSize, string> = {
  sm: "h-7 px-2 text-meta",
  md: "h-8 px-3 text-ui",
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  icon?: IconName;
  /** Render the child element (for example a router link) with button styling. */
  asChild?: boolean;
  ref?: Ref<HTMLButtonElement>;
}

export function Button({
  variant = "secondary",
  size = "md",
  loading = false,
  icon,
  asChild,
  className,
  children,
  disabled,
  type = "button",
  ...rest
}: ButtonProps) {
  const Comp = asChild ? Slot : "button";
  const content: ReactNode = asChild ? (
    children
  ) : (
    <>
      {loading ? <Icon name="LoaderCircle" size={14} className="animate-spin motion-reduce:animate-none" /> : icon ? <Icon name={icon} size={14} /> : null}
      {children}
    </>
  );
  return (
    <Comp
      type={asChild ? undefined : type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={cn(base, variants[variant], sizes[size], className)}
      {...rest}
    >
      {content}
    </Comp>
  );
}

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
  icon: IconName;
  /** Required: an icon-only control has no other accessible name. */
  label: string;
  size?: "sm" | "md";
  variant?: "ghost" | "secondary";
  active?: boolean;
  ref?: Ref<HTMLButtonElement>;
}

export function IconButton({ icon, label, size = "md", variant = "ghost", active, className, type = "button", ...rest }: IconButtonProps) {
  return (
    <button
      type={type}
      aria-label={label}
      aria-pressed={active}
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded-control border transition-colors duration-hover ease-instrument disabled:cursor-not-allowed disabled:opacity-50",
        size === "sm" ? "size-7" : "size-8",
        variant === "ghost"
          ? "border-transparent bg-transparent text-text-2 hover:bg-bg-3 hover:text-text-1 active:bg-bg-2"
          : "border-line-2 bg-bg-2 text-text-2 hover:bg-bg-3 hover:text-text-1 active:bg-bg-1",
        active && "text-accent hover:text-accent",
        className,
      )}
      {...rest}
    >
      <Icon name={icon} size={size === "sm" ? 14 : 16} />
    </button>
  );
}

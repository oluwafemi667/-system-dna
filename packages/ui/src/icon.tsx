"use client";

import type { SVGProps } from "react";
import * as set from "./icons";

export type IconName = keyof typeof set;
/** The only sizes the system allows: 12 inline meta, 14 rows and buttons, 16 nav, 20 empty states. */
export type IconSize = 12 | 14 | 16 | 20;

export const ICON_NAMES = Object.keys(set) as IconName[];

interface IconProps extends Omit<SVGProps<SVGSVGElement>, "ref" | "name" | "size" | "strokeWidth"> {
  name: IconName;
  size?: IconSize;
  /** Set when the icon carries meaning on its own. Otherwise it is hidden from assistive tech. */
  label?: string;
}

export function Icon({ name, size = 14, label, className, ...rest }: IconProps) {
  const Component = set[name];
  return (
    <Component
      width={size}
      height={size}
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden={label ? undefined : true}
      aria-label={label}
      role={label ? "img" : undefined}
      className={className}
      {...rest}
    />
  );
}

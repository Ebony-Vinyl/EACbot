import { forwardRef } from "react";
import type { IconProps } from "@tabler/icons-react";

export const CloudComputerIcon = forwardRef<SVGSVGElement, IconProps>(function CloudComputerIcon({ size = 24, stroke = 1.65, ...props }, ref) {
  return <svg ref={ref} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={stroke} strokeLinecap="round" strokeLinejoin="round" {...props}>
    <rect x="2.5" y="3.5" width="19" height="14" rx="2" />
    <path d="M8 21h8m-4-3.5V21" />
    <path d="M8.2 13.3h7.3a2.1 2.1 0 0 0 .2-4.2 3.8 3.8 0 0 0-7.2-.6 2.4 2.4 0 0 0-.3 4.8Z" />
  </svg>;
});

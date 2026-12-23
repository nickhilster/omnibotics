import * as React from "react"
import * as HoverCardPrimitive from "@radix-ui/react-hover-card"

import { cn } from "@/lib/utils"

const HoverCard = HoverCardPrimitive.Root

const HoverCardTrigger = HoverCardPrimitive.Trigger

const HoverCardContent = React.forwardRef<
  React.ElementRef<typeof HoverCardPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof HoverCardPrimitive.Content>
>(({ className, align = "center", sideOffset = 4, ...props }, ref) => (
  <HoverCardPrimitive.Portal>
    <HoverCardPrimitive.Content
      ref={ref}
      align={align}
      sideOffset={sideOffset}
      className={cn(
      // The canonical popover surface (OM-47): bg-popover is a fully opaque
      // token in every theme, with the border token and the dedicated
      // popover elevation — the same treatment as the app's other popover
      // cards (ProjectContextMenu, SessionMinimap). The bare `border` +
      // shadow-md defaults this shipped with left the surface
      // under-specified; its only consumer is the provider legend card.
      // OM-49: the Portal is load-bearing, not cosmetic. Without it Radix
      // rendered the card inside the sidebar's OverlayScrollbars subtree,
      // whose stacking/paint order loses to the workspace pane; portalling
      // to <body> puts the card on the same top-level layer as the app's
      // dropdowns, selects and tooltips, where its z-50 applies globally.
      "z-50 w-64 rounded-md border border-border bg-popover p-4 text-popover-foreground shadow-popover outline-none data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 origin-[--radix-hover-card-content-transform-origin]",
      className
    )}
      {...props}
    />
  </HoverCardPrimitive.Portal>
))
HoverCardContent.displayName = HoverCardPrimitive.Content.displayName

export { HoverCard, HoverCardTrigger, HoverCardContent }

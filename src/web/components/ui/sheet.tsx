"use client"

import * as React from "react"
import { XIcon } from "lucide-react"
import { Dialog as SheetPrimitive } from "radix-ui"

import { cn } from "@/lib/utils"

/*
 * shadcn Sheet, adapted for the desktop app: Radix's modal mode locks scrolling
 * by injecting a <style> element at run time, which the Tauri CSP
 * (style-src 'self') blocks. The sheet is therefore non-modal by default and
 * draws its own overlay: a plain element that dims the page and swallows the
 * click that closes the sheet, so nothing underneath reacts to it.
 */

const SheetOpenContext = React.createContext<(open: boolean) => void>(() => {})

function Sheet({
  modal = false,
  onOpenChange,
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Root>) {
  const setOpen = React.useCallback((open: boolean) => onOpenChange?.(open), [onOpenChange])
  return (
    <SheetOpenContext.Provider value={setOpen}>
      <SheetPrimitive.Root data-slot="sheet" modal={modal} onOpenChange={onOpenChange} {...props} />
    </SheetOpenContext.Provider>
  )
}

function SheetTrigger({
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Trigger>) {
  return <SheetPrimitive.Trigger data-slot="sheet-trigger" {...props} />
}

function SheetClose({
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Close>) {
  return <SheetPrimitive.Close data-slot="sheet-close" {...props} />
}

function SheetPortal({
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Portal>) {
  return <SheetPrimitive.Portal data-slot="sheet-portal" {...props} />
}

function SheetOverlay({ className, ...props }: React.ComponentProps<"div">) {
  const setOpen = React.useContext(SheetOpenContext)
  return (
    <div
      data-slot="sheet-overlay"
      aria-hidden="true"
      className={cn("sheet-overlay fixed inset-0 z-50", className)}
      onClick={() => setOpen(false)}
      {...props}
    />
  )
}

function SheetContent({
  className,
  children,
  side = "right",
  showCloseButton = true,
  onInteractOutside,
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Content> & {
  side?: "top" | "right" | "bottom" | "left"
  showCloseButton?: boolean
}) {
  return (
    <SheetPortal>
      <SheetOverlay />
      <SheetPrimitive.Content
        data-slot="sheet-content"
        data-side={side}
        className={cn("sheet-content glass-float fixed z-50 flex flex-col text-sm text-foreground outline-hidden", className)}
        onInteractOutside={(e) => {
          onInteractOutside?.(e)
          // The overlay closes the sheet on click; a press elsewhere (a portaled
          // hover card, a tooltip) must not dismiss it.
          if (!e.defaultPrevented) e.preventDefault()
        }}
        {...props}
      >
        {children}
        {showCloseButton && (
          <SheetPrimitive.Close data-slot="sheet-close" className="sheet-close" aria-label="Close">
            <XIcon className="size-4" />
          </SheetPrimitive.Close>
        )}
      </SheetPrimitive.Content>
    </SheetPortal>
  )
}

function SheetHeader({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="sheet-header" className={cn("flex flex-col gap-1 p-4 pr-12", className)} {...props} />
}

function SheetFooter({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="sheet-footer" className={cn("mt-auto flex flex-col gap-2 p-4", className)} {...props} />
}

function SheetTitle({
  className,
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Title>) {
  return (
    <SheetPrimitive.Title
      data-slot="sheet-title"
      className={cn("text-base font-semibold tracking-tight text-foreground", className)}
      {...props}
    />
  )
}

function SheetDescription({
  className,
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Description>) {
  return (
    <SheetPrimitive.Description
      data-slot="sheet-description"
      className={cn("text-xs text-muted-foreground", className)}
      {...props}
    />
  )
}

export {
  Sheet,
  SheetTrigger,
  SheetClose,
  SheetContent,
  SheetHeader,
  SheetFooter,
  SheetTitle,
  SheetDescription,
}

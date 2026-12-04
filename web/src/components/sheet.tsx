import { Drawer, DrawerContent } from "@/components/ui/drawer"
import { useDesktop } from "@/lib/use-desktop"

/** A drawer that comes up from the bottom on phones and slides in from the right on desktop. */
export function Sheet({ open, onOpenChange, children }: { open: boolean; onOpenChange: (o: boolean) => void; children: React.ReactNode }) {
  const desktop = useDesktop()
  return (
    <Drawer open={open} onOpenChange={onOpenChange} direction={desktop ? "right" : "bottom"}>
      <DrawerContent className="data-[vaul-drawer-direction=right]:sm:max-w-md">
        <div className="mx-auto w-full max-w-2xl overflow-y-auto">{children}</div>
      </DrawerContent>
    </Drawer>
  )
}

import { Fragment, type ComponentProps, type ReactNode } from 'react'
import { CAPTION } from '@/components/ui/field'
import {
  Select as SelectRoot,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { cn } from '@/lib/cn'
import { Tip } from './Tip'

export interface SelectOption {
  value: string
  label: string
  /** A mark beside the label, for a value that reads as a state. */
  icon?: ReactNode
  /** Shown right of the label in the open list, for a figure worth choosing by. */
  detail?: ReactNode
  /** Optional heading when options belong to named sections. */
  group?: string | undefined
}

function sectionsOf(options: SelectOption[]): Array<{ label?: string | undefined; items: SelectOption[] }> {
  const sections: Array<{ label?: string | undefined; items: SelectOption[] }> = []
  for (const option of options) {
    const prev = sections.at(-1)
    if (prev && prev.label === option.group) {
      prev.items.push(option)
    } else {
      sections.push({ label: option.group, items: [option] })
    }
  }
  return sections
}

interface SelectProps {
  value: string
  onValueChange: (value: string) => void
  options: SelectOption[]
  /** Accessible name, since the trigger shows a value rather than a label. */
  label: string
  /** What the hover says about the choice, which the pill has no room for. */
  hint?: ReactNode
  variant?: ComponentProps<typeof SelectTrigger>['variant']
  className?: string
  /** Sits inside the trigger ahead of the value, for a status mark and the like. */
  children?: ReactNode
}

/**
 * The native control cannot be styled past its border, and an OS dropdown in
 * the middle of the board reads as another application. This is the same panel
 * the menus use.
 */
export function Select({
  value,
  onValueChange,
  options,
  label,
  hint,
  variant,
  className,
  children,
}: SelectProps) {
  // Told rather than inferred. Radix works the text out from the items it has
  // mounted, so a list that arrives after the first render leaves it blank
  const current = options.find((option) => option.value === value)

  return (
    <SelectRoot
      value={value}
      // A value nobody offered is not a choice. Radix keeps a hidden native
      // select for form compatibility, and a value set while the items are
      // unmounted lands on its empty option, which it then reports back
      onValueChange={(next) => {
        if (options.some((option) => option.value === next)) onValueChange(next)
      }}
    >
      <Tip text={hint}>
        <SelectTrigger variant={variant} className={className} aria-label={label}>
          {/* One item, so a mark ahead of the value travels with it instead of
              being pushed away from its own label */}
          <span className="flex items-center gap-1.5">
            {children}
            <SelectValue>{current?.label}</SelectValue>
          </span>
        </SelectTrigger>
      </Tip>

      <SelectContent position="popper" align="start" sideOffset={6}>
        {options.some((option) => option.group)
          ? sectionsOf(options).map((section, index) => (
              <Fragment key={section.label ?? index}>
                {index > 0 && <SelectSeparator className="mx-1 my-1.5" />}
                <SelectGroup>
                  {section.label && (
                    <SelectLabel className={cn('px-2 py-1 text-[10.5px]', CAPTION)}>
                      {section.label}
                    </SelectLabel>
                  )}
                  {section.items.map((option) => (
                    <SelectItem
                      key={option.value}
                      value={option.value}
                      icon={option.icon}
                      detail={option.detail}
                    >
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </Fragment>
            ))
          : options.map((option) => (
              <SelectItem
                key={option.value}
                value={option.value}
                icon={option.icon}
                detail={option.detail}
              >
                {option.label}
              </SelectItem>
            ))}
      </SelectContent>
    </SelectRoot>
  )
}

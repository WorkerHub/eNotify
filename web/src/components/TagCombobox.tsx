import { useState, useRef, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";

interface TagComboboxProps {
  value: string;
  onChange: (val: string) => void;
  options: string[];
  placeholder?: string;
}

const INPUT =
  "w-full rounded-lg border bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/50 transition-shadow";

export function TagCombobox({
  value,
  onChange,
  options,
  placeholder,
}: TagComboboxProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const containerRef = useRef<HTMLDivElement>(null);

  const filtered = options.filter(
    (o) => value === "" || o.toLowerCase().includes(value.toLowerCase()),
  );
  const showCreate =
    value.trim() !== "" && !options.some((o) => o === value.trim());
  const totalItems = filtered.length + (showCreate ? 1 : 0);

  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        setOpen(false);
        setActiveIndex(-1);
      }
    }
    if (open) document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [open]);

  const selectValue = (next: string) => {
    onChange(next);
    setOpen(false);
    setActiveIndex(-1);
  };

  return (
    <div ref={containerRef} className="relative">
      <input
        role="combobox"
        aria-expanded={open && totalItems > 0}
        aria-autocomplete="list"
        className={INPUT}
        value={value}
        placeholder={placeholder}
        onFocus={() => setOpen(true)}
        onChange={(e) => {
          onChange(e.target.value);
          setOpen(true);
          setActiveIndex(-1);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            setOpen(false);
            setActiveIndex(-1);
          } else if (e.key === "ArrowDown" && totalItems > 0) {
            e.preventDefault();
            setOpen(true);
            setActiveIndex((prev) => (prev + 1) % totalItems);
          } else if (e.key === "ArrowUp" && totalItems > 0) {
            e.preventDefault();
            setOpen(true);
            setActiveIndex((prev) => (prev <= 0 ? totalItems - 1 : prev - 1));
          } else if (e.key === "Enter" && open && activeIndex >= 0) {
            e.preventDefault();
            if (activeIndex < filtered.length) {
              selectValue(filtered[activeIndex]);
            } else if (showCreate) {
              selectValue(value.trim());
            }
          }
        }}
      />
      {open && (filtered.length > 0 || showCreate) && (
        <div
          role="listbox"
          className="absolute z-50 top-full left-0 right-0 mt-1 bg-popover border rounded-lg shadow-3 overflow-hidden animate-popover"
        >
          {filtered.length > 0 && (
            <ul className="max-h-48 overflow-y-auto py-1">
              {filtered.map((option, idx) => (
                <li key={option} role="none">
                  <button
                    type="button"
                    role="option"
                    aria-selected={option === value}
                    className={cn(
                      "w-full text-left px-3 py-2 text-body-sm cursor-pointer hover:bg-accent transition-colors",
                      (option === value || idx === activeIndex) &&
                        "bg-accent font-medium",
                    )}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      selectValue(option);
                    }}
                  >
                    {option}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {showCreate && (
            <button
              type="button"
              role="option"
              aria-selected={activeIndex === filtered.length}
              className={cn(
                "w-full text-left px-3 py-2 text-body-sm cursor-pointer text-primary hover:bg-accent transition-colors flex items-center gap-1.5",
                filtered.length > 0 && "border-t",
                activeIndex === filtered.length && "bg-accent font-medium",
              )}
              onMouseDown={(e) => {
                e.preventDefault();
                selectValue(value.trim());
              }}
            >
              <span>+</span>
              <span>{t("items.tagCreate", { value: value.trim() })}</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}

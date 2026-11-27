"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Check, ChevronDown } from "lucide-react";

export default function Select({
  label, name, options, value, defaultValue = "", onChange,
  placeholder = "Choose an option", disabled = false,
}) {
  const id = useId();
  const button = useRef(null);
  const list = useRef(null);
  const typing = useRef({ text: "", time: 0 });
  const [internalValue, setInternalValue] = useState(defaultValue);
  const [activeIndex, setActiveIndex] = useState(null);
  const [position, setPosition] = useState({ above: false, height: 272 });
  const selectedValue = value ?? internalValue;
  const selectedIndex = options.findIndex((option) => option.value === selectedValue);
  const open = activeIndex !== null && !disabled;
  const display = options[selectedIndex]?.label ?? placeholder;

  useEffect(() => {
    if (!open) return;
    const option = list.current?.children[activeIndex];
    if (!option) return;
    const top = option.offsetTop;
    const bottom = top + option.offsetHeight;
    if (top < list.current.scrollTop) list.current.scrollTop = top;
    if (bottom > list.current.scrollTop + list.current.clientHeight)
      list.current.scrollTop = bottom - list.current.clientHeight;
  }, [activeIndex, open]);

  useEffect(() => {
    if (!open) return;
    function outside(event) {
      if (!button.current?.parentElement.contains(event.target)) setActiveIndex(null);
    }
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  function show(index = Math.max(0, selectedIndex)) {
    if (!options.length) return;
    const rect = button.current.getBoundingClientRect();
    const below = window.innerHeight - rect.bottom - 12;
    const above = rect.top - 12;
    const showAbove = below < 240 && above > below;
    setPosition({ above: showAbove, height: Math.max(64, Math.min(272, showAbove ? above : below)) });
    setActiveIndex(index);
  }

  function choose(index) {
    const option = options[index];
    if (!option) return;
    if (value === undefined) setInternalValue(option.value);
    onChange?.(option.value);
    setActiveIndex(null);
    typing.current.text = "";
  }

  function handleKey(event) {
    switch (event.key) {
      case "ArrowDown":
      case "ArrowUp": {
        event.preventDefault();
        const direction = event.key === "ArrowDown" ? 1 : -1;
        if (open) setActiveIndex(Math.max(0, Math.min(options.length - 1, activeIndex + direction)));
        else show(selectedIndex >= 0 ? selectedIndex : direction === 1 ? 0 : options.length - 1);
        return;
      }
      case "Home":
      case "End":
        event.preventDefault();
        show(event.key === "Home" ? 0 : options.length - 1);
        return;
      case "Enter":
      case " ":
        event.preventDefault();
        if (open) choose(activeIndex);
        else show();
        return;
      case "Escape":
        if (open) {
          event.preventDefault();
          event.stopPropagation();
          setActiveIndex(null);
        }
        return;
      case "Tab":
        setActiveIndex(null);
        return;
      default:
        if (event.key.length !== 1 || event.metaKey || event.ctrlKey || event.altKey) return;
    }

    const now = Date.now();
    const key = event.key.toLowerCase();
    const previous = now - typing.current.time < 650 ? typing.current.text : "";
    const prefix = previous === key ? key : previous + key;
    typing.current = { text: prefix, time: now };
    const from = open ? activeIndex : selectedIndex;
    for (let offset = 1; offset <= options.length; offset++) {
      const index = (from + offset) % options.length;
      if (options[index].label.toLowerCase().startsWith(prefix)) {
        event.preventDefault();
        show(index);
        break;
      }
    }
  }

  return (
    <div className="select-field">
      <label htmlFor={id} id={id + "-label"}>{label}</label>
      <div className="select-control" data-open={open || undefined}>
        {name && <input type="hidden" name={name} value={selectedValue} disabled={disabled} />}
        <button ref={button} id={id} type="button" role="combobox"
          className="select-trigger" disabled={disabled}
          aria-expanded={open} aria-controls={id + "-options"}
          aria-labelledby={id + "-label " + id + "-value"}
          aria-activedescendant={open ? id + "-option-" + activeIndex : undefined}
          onKeyDown={handleKey} onBlur={() => setActiveIndex(null)}
          onClick={() => open ? setActiveIndex(null) : show()}>
          <span id={id + "-value"}>{display}</span>
          <ChevronDown size={16} aria-hidden="true" />
        </button>
        <ul ref={list} id={id + "-options"} role="listbox"
          aria-labelledby={id + "-label"} className="select-options" hidden={!open}
          data-above={position.above || undefined} style={{ maxHeight: position.height }}>
          {open && options.map((option, index) => (
            <li key={option.value} id={id + "-option-" + index} role="option"
              aria-selected={index === selectedIndex} data-active={index === activeIndex || undefined}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => choose(index)}>
              <span>{option.label}</span>
              {index === selectedIndex && <Check size={15} aria-hidden="true" />}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

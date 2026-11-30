import { Children, isValidElement, useId, useRef, type SelectHTMLAttributes, type ReactNode } from "react";

import { SelectMenu } from "./SelectMenu";

type SelectFieldProps = SelectHTMLAttributes<HTMLSelectElement> & {
  label?: string;
  hint?: string;
  children: ReactNode;
};

export function SelectField({ label, hint, id, className = "", children, ...props }: SelectFieldProps) {
  const autoId = useId();
  const fieldId = id || props.name || autoId;
  const nativeRef = useRef<HTMLSelectElement>(null);
  const items = Children.toArray(children);
  const plain = items.every(item => isValidElement<{ value?: string | number; children?: ReactNode; disabled?: boolean }>(item) && item.type === "option" && !item.props.disabled && (typeof item.props.children === "string" || typeof item.props.children === "number"));
  const custom = plain && items.length > 0 && !props.multiple && props.size === undefined && props.value !== undefined && typeof props.onChange === "function";
  const options = items.flatMap(item=>isValidElement<{value?:string|number;children?:ReactNode}>(item)?[{value:String(item.props.value ?? item.props.children),label:String(item.props.children)}]:[]);
  const noteId = hint ? `${fieldId}-note` : undefined;
  return (
    <div className="block space-y-1 text-sm">
      {!custom && label ? <label htmlFor={fieldId} className="ds-field-label">{label.endsWith(":") ? label : label + ":"}</label> : null}
      {custom ? <SelectMenu label={label} value={String(props.value)} options={options} disabled={props.disabled} onChange={value=>{const el=nativeRef.current;if(el){el.value=value;el.dispatchEvent(new Event("change",{bubbles:true}));}}} /> : null}
      <select ref={nativeRef} id={fieldId} className={`${custom?"sr-only":"ds-input"} ${className}`.trim()} aria-describedby={noteId} {...props} tabIndex={custom?-1:props.tabIndex} aria-hidden={custom||undefined}>
        {children}
      </select>
      {hint ? (
        <span id={noteId} className="ds-hint block">
          {hint}
        </span>
      ) : null}
    </div>
  );
}

import { Icon } from "@/components/ui/Icon";
import { useId, type InputHTMLAttributes } from "react";

type TextFieldProps = InputHTMLAttributes<HTMLInputElement> & {
  label?: string;
  requiredMark?: boolean;
  hint?: string;
  error?: string;
};

export function TextField({ label, hint, error, requiredMark = false, id, className = "", ...props }: TextFieldProps) {
  const autoId = useId();
  const fieldId = id || props.name || autoId;
  const noteId = hint || error ? `${fieldId}-note` : undefined;
  return (
    <label className="block space-y-1 text-sm" htmlFor={fieldId}>
      {label ? <span className="ds-field-label">{requiredMark ? label.replace(/:$/, "") : label.endsWith(":") ? label : label + ":"}{requiredMark && props.required ? <span className="desk-required" aria-hidden="true"> *</span> : null}</span> : null}
      {requiredMark ? <span className="desk-text-wrap"><input
        id={fieldId}
        className={`ds-input ${className}`.trim()}
        aria-describedby={noteId}
        aria-invalid={error ? true : undefined}
        {...props}
      />{error ? <Icon name="close" size="sm" className="desk-text-invalid" /> : null}</span> : <input id={fieldId} className={`ds-input ${className}`.trim()} aria-describedby={noteId} aria-invalid={error ? true : undefined} {...props} />}
      {error ? (
        <span id={noteId} className="ds-field-error block" role={requiredMark ? "alert" : undefined}>
          {error}
        </span>
      ) : hint ? (
        <span id={noteId} className="ds-hint block">
          {hint}
        </span>
      ) : null}
    </label>
  );
}

import { forwardRef, type ButtonHTMLAttributes } from 'react';

export type ButtonVariant = 'plain' | 'raised' | 'primary' | 'ghost' | 'danger';
export type ButtonSize = 'xs' | 'sm' | 'md' | 'lg' | 'icon' | 'icon-sm';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  selected?: boolean;
  block?: boolean;
}

const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = 'plain',
    size,
    selected = false,
    block = false,
    className = '',
    ...props
  },
  ref,
) {
  const classes = [
    'ui-btn',
    `ui-btn--${variant}`,
    size ? `ui-btn--${size}` : '',
    selected ? 'is-selected' : '',
    block ? 'ui-btn--block' : '',
    className,
  ].filter(Boolean).join(' ');

  return <button ref={ref} className={classes} {...props} />;
});

export default Button;

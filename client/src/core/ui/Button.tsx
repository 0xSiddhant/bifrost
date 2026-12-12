import type { ComponentProps, ReactNode } from 'react';

/** `ComponentProps<'button'>` carries `ref`, which React 19 passes through as a prop. */
interface ButtonProps extends ComponentProps<'button'> {
  variant?: 'primary' | 'ghost' | 'danger';
  size?: 'md' | 'sm' | 'icon';
  children: ReactNode;
}

export function Button({ variant = 'primary', size = 'md', children, ...rest }: ButtonProps) {
  const classes = ['btn', `btn--${variant}`];
  if (size !== 'md') classes.push(`btn--${size}`);
  return (
    <button type="button" className={classes.join(' ')} {...rest}>
      {children}
    </button>
  );
}

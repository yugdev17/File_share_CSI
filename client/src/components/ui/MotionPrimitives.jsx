import React from 'react';
import { motion } from 'motion/react';
import { cn } from '@/lib/utils';

/**
 * PageShell – fade/slide page transition wrapper
 */
export function PageShell({ children }) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 16 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -16 }}
      transition={{ type: 'spring', stiffness: 400, damping: 25 }}
      className="min-h-screen flex flex-col"
    >
      {children}
    </motion.div>
  );
}

/**
 * GlowButton – spring tap/hover feedback with glow ring
 */
export function GlowButton({
  children,
  className = '',
  variant = 'primary',
  size = 'md',
  disabled = false,
  loading = false,
  onClick,
  type = 'button',
  ...props
}) {
  const variants = {
    primary: 'bg-primary text-primary-foreground hover:bg-emerald-400',
    destructive: 'bg-destructive text-white hover:bg-red-400',
    ghost: 'bg-muted text-muted-foreground hover:bg-muted/50',
  };

  const sizes = {
    md: 'px-5 py-2.5',
    sm: 'px-3 py-1.5 text-xs',
  };

  return (
    <motion.button
      type={type}
      whileHover={{ scale: 1.02 }}
      whileTap={{ scale: 0.98 }}
      disabled={disabled || loading}
      onClick={onClick}
      className={cn(
        'relative inline-flex items-center justify-center gap-2 rounded-xl font-medium transition-colors disabled:opacity-50 disabled:pointer-events-none',
        variants[variant],
        sizes[size] || sizes.md,
        className
      )}
      {...props}
    >
      {loading ? (
        <motion.div
          animate={{ rotate: 360 }}
          transition={{ repeat: Infinity, duration: 1, ease: 'linear' }}
          className="w-4 h-4 border-2 border-current border-t-transparent rounded-full"
        />
      ) : (
        children
      )}
    </motion.button>
  );
}

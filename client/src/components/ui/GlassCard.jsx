import React from 'react';
import { motion } from 'motion/react';
import { cn } from '@/lib/utils';

export function GlassCard({
  children,
  className = '',
  animate = true,
  hover = false,
  ...props
}) {
  return (
    <motion.div
      initial={animate ? { opacity: 0, y: 10 } : { opacity: 1, y: 0 }}
      animate={animate ? { opacity: 1, y: 0 } : { opacity: 1, y: 0 }}
      transition={{ type: 'spring', stiffness: 320, damping: 28 }}
      className={cn(
        'relative rounded-2xl border border-border bg-gradient-to-b from-card to-card/60 backdrop-blur-xl overflow-hidden',
        hover && 'surface-hover',
        className
      )}
      {...props}
    >
      <div className="absolute inset-0 rounded-2xl bg-white/4 blur opacity-30 pointer-events-none" />
      {children}
    </motion.div>
  );
}

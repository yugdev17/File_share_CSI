import React from 'react';
import { motion } from 'motion/react';
import { cn } from '@/lib/utils';

export function GlassCard({
  children,
  className = '',
  animate = true,
  ...props
}) {
  return (
    <motion.div
      initial={animate ? { opacity: 0, y: 12 } : { opacity: 1, y: 0 }}
      animate={animate ? { opacity: 1, y: 0 } : { opacity: 1, y: 0 }}
      transition={{ type: 'spring', stiffness: 300, damping: 30 }}
      className={cn(
        'relative rounded-2xl border border-border bg-gradient-to-b from-card to-card/60 backdrop-blur-xl overflow-hidden',
        className
      )}
      {...props}
    >
      <div className="absolute inset-0 rounded-2xl bg-white/5 blur opacity-20 pointer-events-none" />
      {children}
    </motion.div>
  );
}

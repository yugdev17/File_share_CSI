import React, { useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { ShieldCheck, ShieldAlert } from 'lucide-react';
import { OTPInput, REGEXP_ONLY_DIGITS_AND_CHARS } from 'input-otp';
import { ParticleSphere } from './ParticleSphere';
import { cn } from '@/lib/utils';

const SPRING_TRANSITION = { type: 'spring', stiffness: 450, damping: 28 };

function OTPSlot({ char, hasFakeCaret, isActive, status }) {
  const [pulseKey, setPulseKey] = useState(0);
  const prevCharRef = useRef(char);

  useEffect(() => {
    if (char && char !== prevCharRef.current) setPulseKey((k) => k + 1);
    prevCharRef.current = char;
  }, [char]);

  const isSuccess = status === 'success';
  const isError = status === 'error';

  return (
    <div
      className={cn(
        'relative flex h-12 w-9 sm:h-14 sm:w-11 items-center justify-center rounded-xl border transition-all duration-300 font-mono text-lg sm:text-xl font-bold select-none',
        isSuccess
          ? 'border-emerald-500 bg-emerald-500/10 text-emerald-400'
          : isError
            ? 'border-rose-500 bg-rose-500/10 text-rose-400'
            : isActive
              ? 'border-primary bg-primary/5 text-foreground'
              : 'border-border bg-muted/30 text-muted-foreground'
      )}
    >
      <AnimatePresence mode="popLayout">
        {char ? (
          <motion.span
            key={`char-${char}`}
            initial={{ opacity: 0, scale: 0.5, y: 6 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.7, y: -6 }}
            transition={SPRING_TRANSITION}
            className="absolute"
          >
            {char}
          </motion.span>
        ) : null}
      </AnimatePresence>
      <AnimatePresence>
        {pulseKey > 0 && (
          <motion.div
            key={pulseKey}
            className="absolute inset-0 rounded-xl border border-primary pointer-events-none"
            initial={{ opacity: 0.8, scale: 0.9 }}
            animate={{ opacity: 0, scale: 1.45 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.4, ease: 'easeOut' }}
          />
        )}
      </AnimatePresence>
      {hasFakeCaret && !isSuccess && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <motion.div
            className="bg-primary h-6 w-0.5"
            animate={{ opacity: [1, 0, 1] }}
            transition={{ repeat: Infinity, duration: 1, ease: 'easeInOut' }}
          />
        </div>
      )}
    </div>
  );
}

export function ShareCodeInput({
  value = '',
  onChange,
  onComplete,
  status = 'idle',
  title = 'Enter share code',
  subtitle = 'Paste or type the 8-character code to unlock the file.',
  errorMessage = '',
  disabled = false,
}) {
  const isSuccess = status === 'success';
  const isError = status === 'error';
  const isLoading = status === 'loading';

  const handleChange = (next) => {
    const upper = (next || '').toUpperCase();
    onChange?.(upper);
    if (upper.length === 8) onComplete?.(upper);
  };

  return (
    <div className="relative w-full max-w-md mx-auto rounded-2xl border border-border bg-gradient-to-b from-card to-card/60 p-6 sm:p-8 backdrop-blur-xl overflow-hidden group select-none">
      <div className="absolute -top-12 -right-12 w-32 h-32 bg-primary/10 rounded-full blur-2xl pointer-events-none group-hover:bg-primary/15 transition-colors duration-500" />
      <div className="absolute -bottom-12 -left-12 w-32 h-32 bg-primary/5 rounded-full blur-2xl pointer-events-none" />
      <div className="flex flex-col items-center gap-6">
        <div className="relative w-36 h-36 flex items-center justify-center">
          <div className="absolute inset-0 rounded-full border border-dashed border-primary/30 animate-spin pointer-events-none" style={{ animationDuration: '60s' }} />
          <div className="absolute inset-2 rounded-full border border-primary/15 animate-spin pointer-events-none" style={{ animationDuration: '30s', animationDirection: 'reverse' }} />
          <div className="w-28 h-28 rounded-full overflow-hidden flex items-center justify-center">
            <ParticleSphere
              className="w-full h-full opacity-90"
              status={isSuccess ? 'success' : isError ? 'error' : isLoading ? 'active' : 'idle'}
            />
          </div>
          <AnimatePresence>
            {(isSuccess || isError) && (
              <motion.div
                initial={{ opacity: 0, scale: 0.6 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.6 }}
                className="absolute inset-0 flex items-center justify-center bg-background/40 backdrop-blur-sm rounded-full"
              >
                <div className={cn(
                  'p-3 rounded-full border',
                  isSuccess ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-400' : 'bg-rose-500/20 border-rose-500/40 text-rose-400'
                )}>
                  {isSuccess ? <ShieldCheck className="w-8 h-8" /> : <ShieldAlert className="w-8 h-8" />}
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        <div className="text-center flex flex-col gap-1.5">
          <h3 className="text-sm font-bold tracking-tight text-foreground uppercase">
            {isSuccess ? 'Share Key Verified' : isError ? 'Verification Failed' : title}
          </h3>
          <p className="text-xs text-muted-foreground max-w-xs leading-relaxed">
            {isError && errorMessage ? errorMessage : subtitle}
          </p>
        </div>

        <OTPInput
          maxLength={8}
          value={value}
          onChange={handleChange}
          pattern={REGEXP_ONLY_DIGITS_AND_CHARS}
          disabled={disabled || isLoading}
          containerClassName="flex items-center justify-center gap-1.5 sm:gap-2"
          render={({ slots }) => (
            <div className="flex items-center gap-1.5 sm:gap-2">
              {slots.map((slot, idx) => (
                <OTPSlot key={idx} {...slot} status={status} />
              ))}
            </div>
          )}
        />

        <span className={cn(
          'text-xs font-mono uppercase tracking-widest',
          isSuccess ? 'text-emerald-400' : isError ? 'text-rose-400' : 'text-muted-foreground'
        )}>
          {isLoading
            ? 'Verifying signature...'
            : isSuccess
              ? 'Signature matching complete'
              : isError
                ? 'Code invalid or expired'
                : value.length === 0
                  ? 'Awaiting key signature...'
                  : `Entering signature: ${value.length} / 8`}
        </span>
      </div>
    </div>
  );
}

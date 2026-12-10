"use client";

import { useEffect } from "react";

/**
 * Блокирует прокрутку страницы, пока открыта шторка/модалка (`locked`).
 * На iOS Safari `overflow: hidden` у body не помогает — прокрутка «проваливается»
 * в фон. Поэтому фиксируем body на текущей позиции и возвращаем скролл после.
 */
export function useScrollLock(locked: boolean) {
  useEffect(() => {
    if (!locked) return;
    const { body } = document;
    const y = window.scrollY;
    const prev = {
      position: body.style.position,
      top: body.style.top,
      left: body.style.left,
      right: body.style.right,
      overflow: body.style.overflow,
    };
    body.style.position = "fixed";
    body.style.top = `-${y}px`;
    body.style.left = "0";
    body.style.right = "0";
    body.style.overflow = "hidden";
    return () => {
      Object.assign(body.style, prev);
      window.scrollTo(0, y);
    };
  }, [locked]);
}

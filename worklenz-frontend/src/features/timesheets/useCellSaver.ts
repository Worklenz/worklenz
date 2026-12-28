import { useCallback, useEffect, useRef, useState } from 'react';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import { timesheetsApi, useSaveCellsMutation } from '@/api/timesheets/timesheets.api';
import type { ICellInput, ICellResult } from '@/types/timesheets/timesheets.types';
import type { CellError } from './cell-errors';

/**
 * Wait this long after the last save before asking the API for the week again, so tabbing through
 * several cells costs one fetch. An object so a test can shorten or lengthen it.
 */
export const refetchDebounce = { ms: 800 };

export const cellKey = (taskId: string, date: string) => `${taskId}|${date}`;

export interface CellState {
  /** saving: the request is out. saved: the API accepted it, and the next fetch will carry it. error: refused. */
  status: 'saving' | 'saved' | 'error';
  /** What the cell shows while saving or saved. On error the cell shows the API value again (rollback). */
  seconds: number;
  error?: CellError;
}

interface ApiErrorShape {
  data?: { body?: { code?: string }; message?: string };
}

const wholeRequestError = (error: unknown): CellError => {
  const shaped = error as ApiErrorShape;
  return { code: shaped?.data?.body?.code ?? 'REQUEST_FAILED', message: shaped?.data?.message };
};

/**
 * Saves cells one at a time and keeps the grid honest. The new value shows at once (optimistic). If the
 * API refuses a cell, only that cell goes back to its previous value and shows the reason. After the last
 * save settles, the week is fetched again once, so every total comes from the API.
 */
export function useCellSaver(weekStart: string, serverData: unknown) {
  const dispatch = useAppDispatch();
  const [saveCells] = useSaveCellsMutation();
  const [cells, setCells] = useState<Record<string, CellState>>({});
  const inFlight = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const scheduleRefetch = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(function fire() {
      if (inFlight.current > 0) {
        timer.current = setTimeout(fire, refetchDebounce.ms);
        return;
      }
      timer.current = null;
      dispatch(timesheetsApi.util.invalidateTags(['MyWeek']));
    }, refetchDebounce.ms);
  }, [dispatch]);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    []
  );

  // Once fresh data arrives, accepted cells are in it. Drop their override so the API value shows.
  useEffect(() => {
    setCells(previous => {
      const next: Record<string, CellState> = {};
      let changed = false;
      for (const [key, state] of Object.entries(previous)) {
        if (state.status === 'saved') changed = true;
        else next[key] = state;
      }
      return changed ? next : previous;
    });
  }, [serverData]);

  const save = useCallback(
    async (taskId: string, date: string, seconds: number) => {
      const key = cellKey(taskId, date);
      const input: ICellInput = { taskId, date, seconds };
      setCells(previous => ({ ...previous, [key]: { status: 'saving', seconds } }));
      inFlight.current += 1;
      try {
        const response = await saveCells({ week: weekStart, cells: [input] }).unwrap();
        const result: ICellResult | undefined = response.results.find(r => r.taskId === taskId && r.date === date);
        setCells(previous => ({
          ...previous,
          [key]:
            result?.ok === true
              ? { status: 'saved', seconds: result.seconds ?? seconds }
              : {
                  status: 'error',
                  seconds,
                  error: { code: result?.code ?? 'REQUEST_FAILED', message: result?.message },
                },
        }));
      } catch (error) {
        setCells(previous => ({ ...previous, [key]: { status: 'error', seconds, error: wholeRequestError(error) } }));
      } finally {
        inFlight.current -= 1;
        scheduleRefetch();
      }
    },
    [saveCells, weekStart, scheduleRefetch]
  );

  const clearError = useCallback((taskId: string, date: string) => {
    const key = cellKey(taskId, date);
    setCells(previous => {
      if (previous[key]?.status !== 'error') return previous;
      const { [key]: _removed, ...rest } = previous;
      return rest;
    });
  }, []);

  const refetchNow = useCallback(() => {
    dispatch(timesheetsApi.util.invalidateTags(['MyWeek']));
  }, [dispatch]);

  return { cells, save, clearError, refetchNow };
}

import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import {
  GEOCODE_MAX_RESULTS,
  loadRecentCities,
  recordRecentCity,
  searchPlaces,
} from '../lib/geocode';
import type { HomeCity } from '../live/types';

export const SEARCH_DEBOUNCE_MS = 600;

export interface CitySearchProps {
  readonly homeCity: HomeCity | null;
  readonly onSelectHome: (city: HomeCity) => void;
  readonly onClearHome: () => void;
}

type SearchPhase = 'idle' | 'searching' | 'results' | 'empty' | 'error';

function isAbortError(err: unknown): boolean {
  return (
    (err instanceof DOMException && err.name === 'AbortError') ||
    (err instanceof Error && err.name === 'AbortError')
  );
}

export function CitySearch({ homeCity, onSelectHome, onClearHome }: CitySearchProps) {
  const inputId = useId();
  const listId = useId();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const debounceTimerRef = useRef<number | undefined>(undefined);
  const abortControllerRef = useRef<AbortController | null>(null);

  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [phase, setPhase] = useState<SearchPhase>('idle');
  const [results, setResults] = useState<readonly HomeCity[]>([]);
  const [recentCities, setRecentCities] = useState<readonly HomeCity[]>(() => loadRecentCities());

  const cancelPendingSearch = useCallback(() => {
    if (debounceTimerRef.current !== undefined) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = undefined;
    }
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
  }, []);

  const executeSearch = useCallback(
    async (rawQuery: string) => {
      const trimmed = rawQuery.trim();
      if (trimmed.length === 0) {
        cancelPendingSearch();
        setPhase('idle');
        setResults([]);
        return;
      }

      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
      const controller = new AbortController();
      abortControllerRef.current = controller;

      setPhase('searching');
      setOpen(true);

      try {
        const matches = await searchPlaces(trimmed, { signal: controller.signal });
        if (controller.signal.aborted) return;

        const capped = matches.slice(0, GEOCODE_MAX_RESULTS);
        setResults(capped);
        setPhase(capped.length > 0 ? 'results' : 'empty');
      } catch (err) {
        if (controller.signal.aborted || isAbortError(err)) return;
        setResults([]);
        setPhase('error');
      } finally {
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
        }
      }
    },
    [cancelPendingSearch],
  );

  // Debounce Nominatim queries by 600 ms (in addition to module-level 1 s spacing).
  useEffect(() => {
    const trimmed = query.trim();
    if (trimmed.length === 0) {
      cancelPendingSearch();
      setPhase('idle');
      setResults([]);
      return;
    }

    if (debounceTimerRef.current !== undefined) {
      window.clearTimeout(debounceTimerRef.current);
    }

    debounceTimerRef.current = window.setTimeout(() => {
      debounceTimerRef.current = undefined;
      void executeSearch(trimmed);
    }, SEARCH_DEBOUNCE_MS);

    return () => {
      if (debounceTimerRef.current !== undefined) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = undefined;
      }
    };
  }, [query, cancelPendingSearch, executeSearch]);

  // Abort any in-flight search on unmount.
  useEffect(() => cancelPendingSearch, [cancelPendingSearch]);

  // Close dropdown when clicking/tapping outside.
  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
    };
  }, [open]);

  const handlePickCity = useCallback(
    (city: HomeCity) => {
      cancelPendingSearch();
      setQuery('');
      setResults([]);
      setPhase('idle');
      setOpen(false);
      const updatedRecent = recordRecentCity(city);
      setRecentCities(updatedRecent);
      onSelectHome(city);
    },
    [cancelPendingSearch, onSelectHome],
  );

  const handleClearHome = useCallback(() => {
    cancelPendingSearch();
    setQuery('');
    setResults([]);
    setPhase('idle');
    setOpen(false);
    onClearHome();
  }, [cancelPendingSearch, onClearHome]);

  const handleRetry = useCallback(() => {
    if (debounceTimerRef.current !== undefined) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = undefined;
    }
    void executeSearch(query);
  }, [executeSearch, query]);

  const handleSubmit = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (debounceTimerRef.current !== undefined) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = undefined;
      }
      if (query.trim().length > 0) {
        void executeSearch(query);
      }
    },
    [executeSearch, query],
  );

  const handleKeyDown = useCallback((event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      setOpen(false);
    }
  }, []);

  const trimmedQuery = query.trim();
  const showRecent = open && trimmedQuery.length === 0 && recentCities.length > 0;
  const showDropdown =
    showRecent || (open && trimmedQuery.length > 0 && phase !== 'idle');

  return (
    <div ref={rootRef} className="city-search">
      <div className="city-search-header">
        <label htmlFor={inputId} className="city-search-label">
          Home city
          {homeCity ? (
            <span className="city-search-current"> · {homeCity.name}</span>
          ) : null}
        </label>
      </div>

      <form className="city-search-row" onSubmit={handleSubmit} role="search">
        <input
          ref={inputRef}
          id={inputId}
          type="search"
          className="city-search-input"
          value={query}
          placeholder={homeCity ? 'Change city…' : 'Search city…'}
          autoComplete="off"
          spellCheck={false}
          aria-expanded={showDropdown}
          aria-controls={showDropdown ? listId : undefined}
          onFocus={() => setOpen(true)}
          onChange={(event) => {
            setQuery(event.target.value);
            setOpen(true);
          }}
          onKeyDown={handleKeyDown}
        />
        {homeCity ? (
          <button
            type="button"
            className="city-clear-button"
            onClick={handleClearHome}
            aria-label={`Clear home city ${homeCity.name}`}
          >
            Clear
          </button>
        ) : null}
      </form>

      {showDropdown ? (
        <div id={listId} className="city-search-dropdown" role="region" aria-label="City search results">
          {showRecent ? (
            <>
              <div className="city-search-group-heading">Recent</div>
              <ul className="city-search-list">
                {recentCities.map((city) => (
                  <li key={`${city.name}:${city.lat.toFixed(4)},${city.lon.toFixed(4)}`}>
                    <button
                      type="button"
                      className="city-result-button"
                      onClick={() => handlePickCity(city)}
                    >
                      <span className="city-result-name">{city.name}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          ) : null}

          {!showRecent && phase === 'searching' ? (
            <p className="city-search-message" role="status">
              Searching…
            </p>
          ) : null}

          {!showRecent && phase === 'results' ? (
            <ul className="city-search-list">
              {results.map((city, idx) => (
                <li key={`${city.name}:${city.lat.toFixed(4)},${city.lon.toFixed(4)}:${idx}`}>
                  <button
                    type="button"
                    className="city-result-button"
                    onClick={() => handlePickCity(city)}
                  >
                    <span className="city-result-name">{city.name}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}

          {!showRecent && phase === 'empty' ? (
            <p className="city-search-message" role="status">
              No places found — try city, country
            </p>
          ) : null}

          {!showRecent && phase === 'error' ? (
            <div className="city-search-error" role="status">
              <span className="city-search-error-text">Search unavailable — retry</span>
              <button type="button" className="city-retry-button" onClick={handleRetry}>
                Retry
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

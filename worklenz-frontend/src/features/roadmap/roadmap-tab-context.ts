import { createContext, useContext } from 'react';

/**
 * Which Roadmap tab a Roadmap instance is rendering: the id of a Roadmap saved view, or
 * undefined for the project's built-in Roadmap tab.
 */
export const RoadmapTabContext = createContext<string | undefined>(undefined);

export const useRoadmapTabId = (): string | undefined => useContext(RoadmapTabContext);

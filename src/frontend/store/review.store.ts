import { useMemo } from "react";
import { create } from "zustand";
import { EMPTY_REVIEW, type Review } from "../utils/show-review";

const keyOf = (songId: string) => `ledroom.review.${songId}`;

const load = (songId: string): Review => {
  try {
    return { ...EMPTY_REVIEW, ...JSON.parse(localStorage.getItem(keyOf(songId)) ?? "{}") };
  } catch {
    return EMPTY_REVIEW;
  }
};

/** Song id → its review, as far as it was opened since the start. */
const useReviews = create<Record<string, Review>>(() => ({}));

export const reviewOf = (songId: string): Review => useReviews.getState()[songId] ?? load(songId);

export function changeReview(songId: string, next: Partial<Review>): void {
  const review = { ...reviewOf(songId), ...next };
  useReviews.setState({ [songId]: review });
  localStorage.setItem(keyOf(songId), JSON.stringify(review));
}

export const changeNote = (songId: string, regionId: string, note: string): void =>
  changeReview(songId, { notes: { ...reviewOf(songId).notes, [regionId]: note } });

/** The DJ's notes on a song's show: the same ones in the review and under a selected region. */
export function useReview(songId: string): Review {
  const review = useReviews((s) => s[songId]);
  const stored = useMemo(() => load(songId), [songId]);
  return review ?? stored;
}

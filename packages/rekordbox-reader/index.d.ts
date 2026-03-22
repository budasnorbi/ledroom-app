export enum ChangeIndexes {
  d1ChannelFader = 0,
  d1Time = 1,
  d1Tempo = 2,
  d1IsPlaying = 3,
  d1SongId = 4,
  d1LowKnob = 5,
  d1MidKnob = 6,
  d1HighKnob = 7,

  d2ChannelFader = 8,
  d2Time = 9,
  d2Tempo = 10,
  d2IsPlaying = 11,
  d2SongId = 12,
  d2LowKnob = 13,
  d2MidKnob = 14,
  d2HighKnob = 15
}

export type Changes = [
  d1ChannelFader: number,
  d1Time: number,
  d1Tempo: number,
  d1IsPlaying: boolean,
  d1SongId: number,
  d1LowKnob: number,
  d1MidKnob: number,
  d1HighKnob: number,

  d2ChannelFader: number,
  d2Time: number,
  d2Tempo: number,
  d2IsPlaying: boolean,
  d2SongId: number,
  d2LowKnob: number,
  d2MidKnob: number,
  d2HighKnob: number
];

declare module "rekordbox-reader" {
  export function trackChanges(callback: (changes: Float64Array | null) => void): void;
}

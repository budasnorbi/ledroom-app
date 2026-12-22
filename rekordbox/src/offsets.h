// rekordbox offsets: the fields StemMixer uses and one table per supported
// rekordbox build. The values (with their RE evidence) live in
// src/offsets/rb_<version>.h; verify them with: py tools/check_offsets.py
//
// At load, SelectTable() in stemmixer.cpp compares the running exe's PE header
// (TimeDateStamp + SizeOfImage) with each table's buildStamp/imageSize and
// points R at the match; no match = StemMixer stays inactive. Code reads every
// rekordbox value through R (R->kRvaSetPartIso), never from a version namespace.
//
// Adding a build: copy the newest header to rb_<new>.h, port every value with
// evidence (AGENTS.md), add a kTable_<new> and its kTables entry below.
// Dropping one: delete the header, its table and its kTables entry.
#pragma once
#include <cstddef>
#include <cstdint>

#include "offsets/common.h"
#include "offsets/rb_7_2_19.h"
#include "offsets/rb_7_2_20.h"

struct OffsetBytes {  // expected-bytes pattern
  const uint8_t* p;
  size_t len;
};

// X(kind, namespace inside the version namespace, name). A version header that
// lacks one of these names does not compile. Only U32 values may be kAbsent.
#define RB_FIELDS(X)                     \
  X(U32, rb, kRvaCreateDeckPlayer)       \
  X(BYTES, rb, kCreateDeckPlayerPrologue) \
  X(U32, rb, kGraphPlayersData)          \
  X(U32, rb, kGraphPlayersCount)         \
  X(U32, rb, kRvaStreamingSenderVtbl)    \
  X(U32, rb, kSenderInner)               \
  X(U32, rb, kRvaPlayerIfaceVtbl)        \
  X(I32, rb, kSlotSetPartMute)           \
  X(I32, rb, kSlotSetPartIso)            \
  X(U32, rb, kRvaSetPartMute)            \
  X(U32, rb, kRvaSetPartIso)             \
  X(BYTES, rb, kSetPartIsoBytes)         \
  X(U32, rb, kIfaceCore)                 \
  X(U32, rb, kCoreSource)                \
  X(U32, rb, kIfacePositionObj)          \
  X(U32, rb, kPositionSeconds)           \
  X(U32, rb, kBehaviorBpm)               \
  X(U32, rb, kBehaviorTempoRatio)        \
  X(U32, rb, kBehaviorAudioRunning)      \
  X(U32, rb, kIfacePlayerState)          \
  X(U32, rb, kPlayerStatePlaying)        \
  X(U32, rb, kPlayerStateUiPlayer)       \
  X(U32, rb, kUiPlayerContentId)         \
  X(U32, rb, kRvaSettingsInstance)       \
  X(U32, rb, kSettingsPropertySet)       \
  X(U32, rb, kPropKeysData)              \
  X(U32, rb, kPropKeysCount)             \
  X(U32, rb, kPropValuesData)            \
  X(STR, rb, kDjLayoutKey)               \
  X(STR, rb, kEnable4StemsKey)           \
  X(I32, juce_layout, kPeerFromHwnd)     \
  X(U32, juce_layout, kPeerComponent)    \
  X(U32, juce_layout, kName)             \
  X(U32, juce_layout, kBounds)           \
  X(U32, juce_layout, kChildren)         \
  X(U32, juce_layout, kChildCount)       \
  X(U32, juce_layout, kFlags)            \
  X(U32, juce_layout, kVisibleBit)       \
  X(STR, rb, kPartIsoCompPrefix)         \
  X(I32, rb, kKnobPitch)                 \
  X(I32, rb, kKnobSize)                  \
  X(U32, rb, kRvaMixerGapImm)            \
  X(I32, rb, kMixerGap2Deck)             \
  X(I32, rb, kStemColumnW)               \
  X(U32, rb, kRvaMixerPanelVtbl)         \
  X(I32, rb, kSlotResized)               \
  X(U32, rb, kRvaMixerPanelResized)      \
  X(U32, rb, kRvaIatMidiInOpen)          \
  X(U32, rb, kRvaIatMidiOutOpen)         \
  X(U32, rb, kRvaIatMidiOutShortMsg)     \
  X(U32, rb, kRvaIatMidiOutClose)        \
  X(U32, rb, kMixerBoxRect)              \
  X(U32, rb, kMixerDeckRects)            \
  X(U32, rb, kRvaEqControlCompVtbl)      \
  X(U32, rb, kEqHiValue)                 \
  X(U32, rb, kEqMidValue)                \
  X(U32, rb, kEqLowValue)                \
  X(U32, rb, kRvaMixerControlCompVtbl)   \
  X(U32, rb, kTrimValue)                 \
  X(U32, rb, kRvaCrossFaderCompVtbl)     \
  X(U32, rb, kCrossfaderValue)           \
  X(U32, rb, kRvaChannelFaderCompVtbl)   \
  X(U32, rb, kChannelFaderValue)         \
  X(U32, rb, kRvaCfxPanelVtbl)           \
  X(U32, rb, kCfxPanelBehavior)          \
  X(U32, rb, kRvaCfxControlBehaviorVtbl) \
  X(U32, rb, kCfxValues)                 \
  X(I32, rb, kIsoSteps)                  \
  X(I32, rb, kIsoUnity)                  \
  X(U32, rb, kRvaIsoGainTable)           \
  X(U32, rb, kRvaZoomStemGate)           \
  X(BYTES, rb, kZoomStemGateBytes)       \
  X(U32, rb, kRvaZoomFullMixPath)        \
  X(U32, rb, kRvaZoomPartRead)           \
  X(BYTES, rb, kZoomPartReadBytes)       \
  X(U32, rb, kZoomInnerState)            \
  X(U32, rb, kIfaceState)                \
  X(U32, rb, kRvaWaveWidgetCompVtbl)     \
  X(U32, rb, kWaveWidgetComp)            \
  X(U32, rb, kWidgetWaveData)            \
  X(U32, rb, kRvaWaveDataZoomVtbl)       \
  X(U32, rb, kWaveDataZoomInner)         \
  X(U32, rb, kWidgetFlags)               \
  X(U32, rb, kWidgetLock)                \
  X(U32, rb, kWidgetUpdater)             \
  X(U32, rb, kWidgetTextureSlots)        \
  X(U32, rb, kTextureSlotWidth)          \
  X(U32, rb, kRvaVisibleTiles)           \
  X(U32, rb, kWidgetViewPos)             \
  X(U32, rb, kWidgetViewLength)          \
  X(U32, rb, kWidgetViewWidth)           \
  X(U32, rb, kWidgetTileWidth)           \
  X(U32, rb, kWidgetImage)               \
  X(U32, rb, kWidgetImage2)              \
  X(U32, rb, kImgRef)                    \
  X(U32, rb, kImgTileLock)               \
  X(U32, rb, kImgTiles)                  \
  X(U32, rb, kImgInitData)               \
  X(U32, rb, kImgInitSource)             \
  X(U32, rb, kImgInitArgs)               \
  X(U32, rb, kImgRenderArg)              \
  X(U32, rb, kImgRenderArgs)             \
  X(U32, rb, kImgColor)                  \
  X(U32, rb, kRvaOperatorNew)            \
  X(U32, rb, kTileSize)                  \
  X(U32, rb, kTileRef)                   \
  X(U32, rb, kRvaTileCtor)               \
  X(U32, rb, kRvaTileInit)               \
  X(U32, rb, kRvaTileRender)             \
  X(U32, rb, kZoomStemContainer)         \
  X(U32, rb, kZoomHiddenCount)           \
  X(U32, rb, kRvaStemMode)               \
  X(U32, rb, kRvaStemCount)              \
  X(U32, rb, kRvaStemPartReady)          \
  X(U32, rb, kRvaSpinLockEnter)          \
  X(STR, rb, kStemWaveformKey)           \
  X(U32, rb, kRvaImporter)               \
  X(U32, rb, kRvaImportPaths)            \
  X(U32, rb, kRvaAppSettings)            \
  X(U32, rb, kRvaLibraryProtected)       \
  X(U32, rb, kRvaStringFromWide)         \
  X(U32, rb, kRvaStringDtor)             \
  X(U32, rb, kRvaMainDb)                 \
  X(U32, rb, kRvaDbQuery)                \
  X(U32, rb, kRvaVarInit)                \
  X(U32, rb, kRvaVarDtor)                \
  X(U32, rb, kRvaVarCount)               \
  X(U32, rb, kRvaVarIndex)               \
  X(U32, rb, kRvaVarProperty)            \
  X(U32, rb, kRvaVarToString)            \
  X(U32, rb, kRvaUpdaterLaunch)          \
  X(U32, rb, kRvaUpdaterAutoCall)        \
  X(U32, rb, kRvaFxBeatDown)             \
  X(BYTES, rb, kFxBeatDownBytes)         \
  X(U32, rb, kRvaFxBeatDownCallMultiClick) \
  X(U32, rb, kRvaFxBeatDownCallMulti)    \
  X(U32, rb, kRvaFxBeatDownCallSingleClick) \
  X(U32, rb, kRvaFxBeatDownCallSingle)

#define RB_FIELD_TYPE_U32 uint32_t
#define RB_FIELD_TYPE_I32 int
#define RB_FIELD_TYPE_BYTES OffsetBytes
#define RB_FIELD_TYPE_STR const char*

struct OffsetTable {
  const char* versionName;
  uint32_t buildStamp;  // IMAGE_FILE_HEADER::TimeDateStamp of that rekordbox.exe
  uint32_t imageSize;   // IMAGE_OPTIONAL_HEADER::SizeOfImage
#define RB_MEMBER(kind, space, name) RB_FIELD_TYPE_##kind name;
  RB_FIELDS(RB_MEMBER)
#undef RB_MEMBER
};

// Table of the version namespace RB_NS, members in RB_FIELDS order.
#define RB_INIT_U32(v) v,
#define RB_INIT_I32(v) v,
#define RB_INIT_BYTES(v) OffsetBytes{v, sizeof(v)},
#define RB_INIT_STR(v) v,
#define RB_INIT(kind, space, name) RB_INIT_##kind(RB_NS::space::name)

#define RB_NS v7_2_19
inline constexpr OffsetTable kTable_7_2_19 = {RB_NS::kVersionName, RB_NS::kBuildStamp, RB_NS::kImageSize,
                                              RB_FIELDS(RB_INIT)};
#undef RB_NS
#define RB_NS v7_2_20
inline constexpr OffsetTable kTable_7_2_20 = {RB_NS::kVersionName, RB_NS::kBuildStamp, RB_NS::kImageSize,
                                              RB_FIELDS(RB_INIT)};
#undef RB_NS

inline constexpr const OffsetTable* kTables[] = {&kTable_7_2_19, &kTable_7_2_20};

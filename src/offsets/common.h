// Shared by every src/offsets/rb_<version>.h.
#pragma once
#include <cstdint>

// A value not ported for that build. Only uint32_t fields may be absent; every
// feature checks its fields (Has() in stemmixer.cpp) and logs
// "<feature> disabled: not ported for rekordbox <version>" instead of running.
constexpr uint32_t kAbsent = 0xffffffffu;

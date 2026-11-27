#include "pch.h"
#include <algorithm>

DWORD GetProcId(const wchar_t *procName)
{
	DWORD procId = 0;
	HANDLE hSnap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
	if (hSnap != INVALID_HANDLE_VALUE)
	{
		PROCESSENTRY32 procEntry;
		procEntry.dwSize = sizeof(procEntry);

		if (Process32First(hSnap, &procEntry))
		{
			do
			{
				if (!_wcsicmp(procEntry.szExeFile, procName))
				{
					procId = procEntry.th32ProcessID;
					break;
				}
			} while (Process32Next(hSnap, &procEntry));
		}
	}

	CloseHandle(hSnap);
	return procId;
}

uintptr_t GetModuleBaseAddress(DWORD procId, const wchar_t *modName)
{
	uintptr_t modBaseAddr = 0;
	HANDLE hSnap = CreateToolhelp32Snapshot(TH32CS_SNAPMODULE | TH32CS_SNAPMODULE32, procId);
	if (hSnap != INVALID_HANDLE_VALUE)
	{
		MODULEENTRY32 modEntry;
		modEntry.dwSize = sizeof(modEntry);

		if (Module32First(hSnap, &modEntry))
		{
			do
			{
				if (!_wcsicmp(modEntry.szModule, modName))
				{
					modBaseAddr = (uintptr_t)modEntry.modBaseAddr;
					break;
				}
			} while (Module32Next(hSnap, &modEntry));
		}
	}

	CloseHandle(hSnap);
	return modBaseAddr;
}

uintptr_t FindDMAAddy(HANDLE hProc, uintptr_t ptr, std::vector<unsigned int> offsets)
{
	uintptr_t addr = ptr;
	for (unsigned int i = 0; i < offsets.size(); ++i)
	{
		ReadProcessMemory(hProc, (BYTE *)addr, &addr, sizeof(addr), 0);
		addr += offsets[i];
	}
	return addr;
}

// One value to read: its size and the pointer chain to it (static offset from the
// rekordbox.exe base, then the offsets to follow). Offsets are for rekordbox 6.6.8.
struct Chain
{
	unsigned int size;
	uintptr_t baseOffset;
	std::vector<unsigned int> offsets;
};

static const std::vector<Chain> chains = {
		// DECK 1
		{sizeof(float), 0x03F7BCD8, {0xF0, 0x408, 0x0, 0x238, 0x0, 0x410, 0x30, 0xC}}, // CHANNEL FADER
		{sizeof(double), 0x03FCB738, {0x0, 0x1F8, 0x128, 0x108, 0x138}},              // TIME
		{4, 0x03FBF5E0, {0x160, 0x130, 0x18, 0x18C}},                                  // TEMPO
		{sizeof(unsigned char), 0x03FCB738, {0x0, 0x230, 0x188}},                      // IS PLAYING
		{4, 0x03FACE70, {0x8, 0x98, 0x0, 0x120}},                                      // SONG ID
		{sizeof(double), 0x03FBF5E0, {0xD0, 0x40, 0x20, 0x260}},                       // LOW KNOB
		{sizeof(double), 0x03FBF5E0, {0xD0, 0x40, 0x20, 0x258}},                       // MID KNOB
		{sizeof(double), 0x03FBF5E0, {0xD0, 0x40, 0x20, 0x250}},                       // HIGH KNOB

		// DECK 2
		{sizeof(float), 0x03FC0220, {0x8, 0x180, 0x28, 0x150, 0x8, 0x410, 0x30, 0x10}}, // CHANNEL FADER
		{sizeof(double), 0x03FCB738, {0x8, 0x230, 0x138}},                               // TIME
		{4, 0x03FC04F0, {0x0, 0x58, 0x8, 0x58, 0x24}},                                   // TEMPO
		{sizeof(unsigned char), 0x03FCB738, {0x8, 0x218, 0x50, 0x108, 0x188}},           // IS PLAYING
		{4, 0x03F626C8, {0x58, 0x50, 0xB0}},                                             // SONG ID
		{sizeof(double), 0x03FBF5E0, {0xD8, 0x40, 0x20, 0x260}},                         // LOW KNOB
		{sizeof(double), 0x03FBF5E0, {0xD8, 0x40, 0x20, 0x258}},                         // MID KNOB
		{sizeof(double), 0x03FBF5E0, {0xD8, 0x40, 0x20, 0x250}},                         // HIGH KNOB
};

// How often the pointer chains are followed again (ms): rekordbox moves some of
// its objects when tracks are loaded, which leaves resolved addresses stale.
static const ULONGLONG RESOLVE_INTERVAL_MS = 250;
// How often to look for the rekordbox process while it isn't running (ms).
static const ULONGLONG ATTACH_RETRY_MS = 1000;

static HANDLE hProcess = nullptr;
static uintptr_t base = 0;
static std::vector<uintptr_t> addresses;
static ULONGLONG resolvedAt = 0;
static ULONGLONG attachTriedAt = 0;
// Returned to the caller; static so the pointer stays valid after getData returns.
static std::vector<unsigned char> data;

// Open rekordbox (again) if it isn't open: it may start after this DLL or restart.
static bool attach()
{
	if (hProcess)
	{
		DWORD code = 0;
		if (GetExitCodeProcess(hProcess, &code) && code == STILL_ACTIVE)
			return true;
		CloseHandle(hProcess);
		hProcess = nullptr;
	}
	const ULONGLONG now = GetTickCount64();
	if (now - attachTriedAt < ATTACH_RETRY_MS)
		return false;
	attachTriedAt = now;

	const DWORD procId = GetProcId(L"rekordbox.exe");
	if (!procId)
		return false;
	base = GetModuleBaseAddress(procId, L"rekordbox.exe");
	hProcess = OpenProcess(PROCESS_VM_READ | PROCESS_QUERY_LIMITED_INFORMATION, FALSE, procId);
	resolvedAt = 0;
	return hProcess != nullptr;
}

/**
 * Current deck values, concatenated in `chains` order. Empty while rekordbox is
 * not running. A value that can't be read (e.g. no track loaded) reads as zeros.
 */
std::vector<unsigned char> *getData()
{
	data.clear();
	if (!attach())
		return &data;

	const ULONGLONG now = GetTickCount64();
	if (resolvedAt == 0 || now - resolvedAt >= RESOLVE_INTERVAL_MS)
	{
		addresses.clear();
		for (const Chain &chain : chains)
			addresses.push_back(FindDMAAddy(hProcess, base + chain.baseOffset, chain.offsets));
		resolvedAt = now;
	}

	for (size_t i = 0; i < chains.size(); i++)
	{
		const size_t at = data.size();
		data.resize(at + chains[i].size, 0);
		if (!ReadProcessMemory(hProcess, (LPCVOID)addresses[i], data.data() + at, chains[i].size, nullptr))
			std::fill(data.begin() + at, data.end(), 0);
	}
	return &data;
}

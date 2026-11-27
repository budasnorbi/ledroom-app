#pragma once
#include <vector>

#ifdef READER_EXPORTS
#define READER_API __declspec(dllexport)
#else
#define READER_API __declspec(dllimport)
#endif

extern "C" READER_API std::vector<unsigned char> *getData();

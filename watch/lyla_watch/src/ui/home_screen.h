#pragma once
#include <string>

enum class OrbMood { Idle, Listening, Speaking };

/// The first screen: time, date, battery, and an orb where Lyla's head will be.
void homeBegin(void (*onOrbTap)());
void homeUpdate(const std::string& time, const std::string& date, const std::string& battery);
void homeSetOrb(OrbMood mood, const char* caption);

#pragma once
#include <string>

enum class OrbMood { Idle, Listening, Speaking };

/// The first screen: time, date, battery, and Lyla's head. An orb stands in for her when the watch has
/// no pictures of her.
void homeBegin(void (*onTap)());
void homeUpdate(const std::string& time, const std::string& date, const std::string& battery);
/// Whether her head is shown, rather than the orb.
bool homeHasHead();
void homeSetOrb(OrbMood mood, const char* caption);

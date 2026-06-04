#include <iostream>
#include <string>

#include "util.h"
#include "AddressUtil.h"

static int g_failures = 0;

static void expect(bool cond, const std::string &name)
{
    if(cond) {
        std::cout << "[PASS] " << name << std::endl;
    } else {
        std::cout << "[FAIL] " << name << std::endl;
        g_failures++;
    }
}

static bool expectThrowsParseUInt64(const std::string &s)
{
    try {
        (void)util::parseUInt64(s);
        return false;
    } catch(...) {
        return true;
    }
}

int main()
{
    expect(util::parseUInt64("42") == 42, "parseUInt64 decimal");
    expect(util::parseUInt64("0x10") == 16, "parseUInt64 hex prefix");
    expect(util::parseUInt64("10h") == 16, "parseUInt64 hex suffix");
    expect(expectThrowsParseUInt64(""), "parseUInt64 empty throws");
    expect(expectThrowsParseUInt64("0x"), "parseUInt64 empty hex throws");

    expect(util::trim("   abc  ") == "abc", "trim strips spaces");
    expect(util::trim("      ") == "", "trim handles all-space input");

    expect(util::isHex("deadBEEF"), "isHex valid");
    expect(!util::isHex("xyz"), "isHex invalid");

    const std::string valid = "1BoatSLRHtKNngkdXEeobR76b53LETtpyT";
    expect(Address::verifyAddress(valid), "verifyAddress valid sample");
    expect(!Address::verifyAddress(valid + "x"), "verifyAddress rejects overlength");
    expect(!Address::verifyAddress("1BoatSLRHtKNngkdXEeobR76b53LETtp!"), "verifyAddress rejects invalid charset");

    if(g_failures == 0) {
        std::cout << "All unit tests passed" << std::endl;
        return 0;
    }

    std::cout << g_failures << " test(s) failed" << std::endl;
    return 1;
}

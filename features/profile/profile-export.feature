@BR-PRO-011
Feature: Export owned profile information
  Scenario: A signed-in person downloads their information from Profile
    Given a synthetic person with profile facts, a retained snapshot and search criteria history
    And other profiles exist in the same tenant and for the same account in another tenant
    When the person downloads the Profile export
    Then the download contains their live facts, retained snapshots and search criteria versions
    And it contains no other profile's information or operational metadata
    And callers without profile read permission cannot download it

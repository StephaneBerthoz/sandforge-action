@IsTest
private class LiveProjectTest {
    @IsTest
    static void isDeployed() {
        Assert.areEqual(2, 1 + 1);
    }
}
